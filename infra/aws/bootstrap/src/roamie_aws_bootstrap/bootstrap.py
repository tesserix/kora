import json
import os
import re
import sys
from collections.abc import Mapping
from typing import Protocol


class Boundary(Protocol):
    def gateway_secret(self, stage: str) -> str: ...

    def account_id(self) -> str: ...

    def parameter(self, name: str) -> tuple[str, str]: ...

    def secret(self, arn: str) -> str: ...


PRODUCTION_HOST = "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com"
ACCOUNTS = {"production": "838547582458", "development": "737498657979"}
# Product names per stage (parameters, database roles, gateway identity): production keeps
# its pre-rename name until its migration.
PRODUCTS = {"production": "roamie", "development": "kora"}
SECRET_ENV = frozenset(
    {
        "PGPASSWORD",
        "PGUSER",
        "PLACES_API_KEY",
        "APPLE_TEAM_ID",
        "APPLE_KEY_ID",
        "APPLE_PRIVATE_KEY",
        "RESEND_API_KEY",
        "EMAIL_RECIPIENT_ALLOWLIST",
        "SWAGGER_ALLOWED_EMAILS",
        "SWAGGER_SESSION_KEY",
    }
)


def resolve_environment(env: Mapping[str, str], boundary: Boundary) -> dict[str, str]:
    stage = env.get("ROAMIE_STAGE", "")
    if stage not in ACCOUNTS or env.get("AWS_REGION") != "ap-south-1":
        raise ValueError("a supported stage in Mumbai is required")
    if boundary.account_id() != ACCOUNTS[stage]:
        raise ValueError("stage and account must match")
    if stage == "production" and (
        env.get("PGHOST") != PRODUCTION_HOST
        or env.get("PGDATABASE") != "roamie_production"
        or env.get("PGUSER") not in {"roamie_app", "roamie_console", "roamie_migration"}
    ):
        raise ValueError("production requires the isolated Kora database and role")
    raw: object = json.loads(env.get("SSM_PARAMETERS", "{}"))
    if not isinstance(raw, dict):
        raise ValueError("parameter map must be an object")
    parameters: dict[str, str] = {}
    for key, name in raw.items():
        if key not in SECRET_ENV or not isinstance(name, str):
            raise ValueError("unsupported secret environment name")
        if stage == "production":
            passwords = {
                "roamie_app": "db/runtime-password",
                "roamie_console": "db/console-password",
                "roamie_migration": "db/migration-password",
            }
            expected = {
                "PGPASSWORD": passwords[env["PGUSER"]],
                "PLACES_API_KEY": "places/api-key",
                "APPLE_TEAM_ID": "auth/apple/team-id",
                "APPLE_KEY_ID": "auth/apple/key-id",
                "APPLE_PRIVATE_KEY": "auth/apple/private-key",
                "RESEND_API_KEY": "resend/api-key",
                "EMAIL_RECIPIENT_ALLOWLIST": "mail/recipient-allowlist",
            }
            if key not in expected or name != "/roamie/production/" + expected[key]:
                raise ValueError("unexpected production parameter")
            parameters[key] = name
            continue
        shared_resend = key == "RESEND_API_KEY" and re.fullmatch(
            r"arn:aws:secretsmanager:ap-south-1:737498657979:secret:/shared/development/resend/api-key-[A-Za-z0-9]{6}",
            name,
        )
        if not shared_resend and not re.fullmatch(
            r"/kora/development/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", name
        ):
            raise ValueError("parameter must belong to Kora development")
        parameters[key] = name
    resolved = dict(env)
    resolved.pop("SSM_PARAMETERS", None)
    for key, name in parameters.items():
        if name.startswith("arn:aws:secretsmanager:"):
            kind, value = "SecureString", boundary.secret(name)
        else:
            kind, value = boundary.parameter(name)
        if kind != "SecureString" or not value:
            raise ValueError("a nonempty SecureString parameter is required")
        resolved[key] = value
    if (
        env.get("PGUSER") == PRODUCTS[stage] + "_app"
        and env.get("AI_ENABLED") == "true"
    ):
        credential = json.loads(boundary.gateway_secret(stage))
        for field in ("client_id", "client_secret"):
            field_value = (
                credential.get(field) if isinstance(credential, dict) else None
            )
            if not isinstance(field_value, str) or not field_value.strip():
                raise ValueError("invalid Platform machine credential")
            resolved["ROAMIE_GATEWAY_" + field.upper()] = field_value
    return resolved


class AwsBoundary:
    def __init__(self) -> None:
        import boto3
        from botocore.config import Config

        config = Config(
            connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2}
        )
        self.sts = boto3.client("sts", region_name="ap-south-1", config=config)
        self.ssm = boto3.client("ssm", region_name="ap-south-1", config=config)
        self.secrets = boto3.client(
            "secretsmanager", region_name="ap-south-1", config=config
        )

    def gateway_secret(self, stage: str) -> str:
        import boto3

        product = PRODUCTS[stage]
        session = self.sts.assume_role(
            RoleArn=f"arn:aws:iam::916521377677:role/{product}-{stage}-gateway-reader",
            RoleSessionName="roamie-api",
            DurationSeconds=900,
        )["Credentials"]
        reader = boto3.client(
            "secretsmanager",
            region_name="ap-south-1",
            config=self.secrets.meta.config,
            aws_access_key_id=session["AccessKeyId"],
            aws_secret_access_key=session["SecretAccessKey"],
            aws_session_token=session["SessionToken"],
        )
        return str(
            reader.get_secret_value(
                SecretId=f"platform/agents/{stage}/{product}-api-{stage}"
            )["SecretString"]
        )

    def account_id(self) -> str:
        return self.sts.get_caller_identity()["Account"]

    def parameter(self, name: str) -> tuple[str, str]:
        parameter = self.ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]
        return parameter.get("Type", ""), parameter.get("Value", "")

    def secret(self, arn: str) -> str:
        return str(self.secrets.get_secret_value(SecretId=arn).get("SecretString", ""))


def main() -> None:
    try:
        if sys.argv[1:] == ["init-db"]:
            from .database import main as initialize_database

            initialize_database()
            return
        env = resolve_environment(os.environ, AwsBoundary())
        os.execve("/app/roamie-api", ["/app/roamie-api", *sys.argv[1:]], env)
    except Exception:
        # SDK exceptions can include response details; never emit them at this boundary.
        print(
            "Kora AWS bootstrap failed; verify identity and parameter access",
            file=sys.stderr,
        )
        raise SystemExit(1) from None
