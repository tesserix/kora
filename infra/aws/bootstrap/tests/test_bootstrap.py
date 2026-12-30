import json

import pytest

from roamie_aws_bootstrap import resolve_environment


class Boundary:
    def __init__(
        self, account: str = "737498657979", kind: str = "SecureString"
    ) -> None:
        self.account = account
        self.kind = kind
        self.reads: list[str] = []

    def gateway_secret(self, stage: str) -> str:
        raise AssertionError("unexpected gateway read")

    def account_id(self) -> str:
        return self.account

    def secret(self, arn: str) -> str:
        raise AssertionError("unexpected shared secret read")

    def parameter(self, name: str) -> tuple[str, str]:
        self.reads.append(name)
        return self.kind, "synthetic-not-a-real-secret"


def config() -> dict[str, str]:
    return {
        "ROAMIE_STAGE": "development",
        "AWS_REGION": "ap-south-1",
        "SSM_PARAMETERS": json.dumps(
            {"PGPASSWORD": "/kora/development/db/runtime-password"}
        ),
    }


def test_only_named_secrets_enter_child_environment() -> None:
    boundary = Boundary()
    original = config()
    resolved = resolve_environment(original, boundary)
    assert resolved["PGPASSWORD"] == "synthetic-not-a-real-secret"
    assert boundary.reads == ["/kora/development/db/runtime-password"]
    assert "PGPASSWORD" not in original
    assert "SSM_PARAMETERS" not in resolved


def test_swagger_session_credentials_are_loaded_only_from_product_secure_parameters() -> (
    None
):
    boundary = Boundary()
    env = config()
    mapping = {
        "SWAGGER_ALLOWED_EMAILS": "/kora/development/auth/swagger/allowed-emails",
        "SWAGGER_SESSION_KEY": "/kora/development/auth/swagger/session-key",
    }
    env["SSM_PARAMETERS"] = json.dumps(mapping)
    resolved = resolve_environment(env, boundary)
    assert set(boundary.reads) == set(mapping.values())
    assert resolved["SWAGGER_SESSION_KEY"] == "synthetic-not-a-real-secret"
    assert "SWAGGER_SESSION_KEY" not in env


@pytest.mark.parametrize("account", ["838547582458", "916521377677", "unknown"])
def test_wrong_account_cannot_read_any_secret(account: str) -> None:
    boundary = Boundary(account)
    with pytest.raises(ValueError):
        resolve_environment(config(), boundary)
    assert boundary.reads == []


@pytest.mark.parametrize(
    "key,value", [("ROAMIE_STAGE", "production"), ("AWS_REGION", "us-east-1")]
)
def test_wrong_stage_or_region_is_rejected(key: str, value: str) -> None:
    env = config()
    env[key] = value
    boundary = Boundary()
    with pytest.raises(ValueError):
        resolve_environment(env, boundary)
    assert boundary.reads == []


@pytest.mark.parametrize(
    "mapping",
    [
        {"PGPASSWORD": "/roamie/production/db/runtime-password"},
        {"PGPASSWORD": "/roamie/development/db/runtime-password"},
        {"PGPASSWORD": "/kora/development/../production/key"},
        {"PGPASSWORD": "/another/development/key"},
        {"PATH": "/kora/development/key"},
        {"AWS_ACCESS_KEY_ID": "/kora/development/key"},
        {"PGPASSWORD": 7},
        ["PGPASSWORD"],
    ],
)
def test_invalid_maps_are_rejected_before_reading_values(mapping: object) -> None:
    env = config()
    env["SSM_PARAMETERS"] = json.dumps(mapping)
    boundary = Boundary()
    with pytest.raises(ValueError):
        resolve_environment(env, boundary)
    assert boundary.reads == []


def test_plaintext_parameters_are_refused() -> None:
    with pytest.raises(ValueError):
        resolve_environment(config(), Boundary(kind="String"))


SHARED_RESEND = "arn:aws:secretsmanager:ap-south-1:737498657979:secret:/shared/development/resend/api-key-Abc123"


def test_shared_resend_secret_is_loaded_from_secrets_manager() -> None:
    class SharedBoundary(Boundary):
        def secret(self, arn: str) -> str:
            self.reads.append(arn)
            return "synthetic-resend-key"

    env = config()
    env["SSM_PARAMETERS"] = json.dumps({"RESEND_API_KEY": SHARED_RESEND})
    boundary = SharedBoundary()
    assert (
        resolve_environment(env, boundary)["RESEND_API_KEY"] == "synthetic-resend-key"
    )
    assert boundary.reads == [SHARED_RESEND]


@pytest.mark.parametrize(
    "key,arn",
    [
        ("PGPASSWORD", SHARED_RESEND),
        ("RESEND_API_KEY", SHARED_RESEND.replace("737498657979", "838547582458")),
        ("RESEND_API_KEY", SHARED_RESEND.replace("/development/", "/production/")),
        ("RESEND_API_KEY", SHARED_RESEND.replace("resend/api-key", "other/api-key")),
    ],
)
def test_other_shared_secret_access_is_refused(key: str, arn: str) -> None:
    env = config()
    env["SSM_PARAMETERS"] = json.dumps({key: arn})
    boundary = Boundary()
    with pytest.raises(ValueError):
        resolve_environment(env, boundary)
    assert boundary.reads == []


def test_production_parameters_require_production_account_and_namespace():
    env = {
        **config(),
        "ROAMIE_STAGE": "production",
        "PGHOST": "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com",
        "PGDATABASE": "roamie_production",
        "PGUSER": "roamie_app",
        "SSM_PARAMETERS": json.dumps(
            {"PGPASSWORD": "/roamie/production/db/runtime-password"}
        ),
    }
    prod = Boundary("838547582458")
    assert resolve_environment(env, prod)["PGPASSWORD"] == "synthetic-not-a-real-secret"
    for changes in (
        {"PGHOST": "localhost"},
        {"PGDATABASE": "mark8ly"},
        {"PGUSER": "postgres"},
        {"SSM_PARAMETERS": config()["SSM_PARAMETERS"]},
        {
            "SSM_PARAMETERS": json.dumps(
                {"PGPASSWORD": "/roamie/production/db/migration-password"}
            )
        },
    ):
        with pytest.raises(ValueError):
            resolve_environment({**env, **changes}, prod)
    assert len(prod.reads) == 1
    with pytest.raises(ValueError):
        resolve_environment(env, Boundary())


class Platform(Boundary):
    def gateway_secret(self, stage: str) -> str:
        self.reads.append("gateway:" + stage)
        return '{"client_id":"synthetic","client_secret":"fixture"}'


def test_platform_credentials_only_for_production_runtime() -> None:
    class Platform(Boundary):
        def gateway_secret(self, stage: str) -> str:
            self.reads.append("gateway")
            return '{"client_id":"synthetic","client_secret":"fixture"}'

    boundary = Platform("838547582458")
    env = dict(
        ROAMIE_STAGE="production",
        AWS_REGION="ap-south-1",
        PGHOST="prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com",
        PGDATABASE="roamie_production",
        PGUSER="roamie_migration",
        AI_ENABLED="true",
    )
    resolve_environment(env, boundary)
    assert not boundary.reads
    env["PGUSER"] = "roamie_app"
    resolved = resolve_environment(env, boundary)
    assert resolved["ROAMIE_GATEWAY_CLIENT_ID"] == "synthetic"
    assert resolved["ROAMIE_GATEWAY_CLIENT_SECRET"] == "fixture"
    assert boundary.reads == ["gateway"]


def test_development_api_reads_its_own_platform_credential() -> None:
    boundary = Platform()
    env = {
        **config(),
        "PGUSER": "kora_app",
        "AI_ENABLED": "true",
        "SSM_PARAMETERS": "{}",
    }
    resolved = resolve_environment(env, boundary)
    assert resolved["ROAMIE_GATEWAY_CLIENT_ID"] == "synthetic"
    assert boundary.reads == ["gateway:development"]
    boundary.reads.clear()
    resolve_environment({**env, "AI_ENABLED": "false"}, boundary)
    assert boundary.reads == []


def ssm_mapping(parameter: str) -> str:
    return json.dumps({"PGPASSWORD": f"/roamie/production/db/{parameter}"})


def test_console_role_reads_only_its_own_password() -> None:
    env = {
        **config(),
        "ROAMIE_STAGE": "production",
        "PGHOST": "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com",
        "PGDATABASE": "roamie_production",
        "PGUSER": "roamie_console",
        "SSM_PARAMETERS": ssm_mapping("console-password"),
    }
    prod = Boundary("838547582458")
    assert resolve_environment(env, prod)["PGPASSWORD"] == "synthetic-not-a-real-secret"
    for name in ("runtime-password", "migration-password"):
        other = ssm_mapping(name)
        with pytest.raises(ValueError):
            resolve_environment({**env, "SSM_PARAMETERS": other}, prod)


@pytest.mark.parametrize(
    ("key", "path"),
    [
        ("APPLE_TEAM_ID", "team-id"),
        ("APPLE_KEY_ID", "key-id"),
        ("APPLE_PRIVATE_KEY", "private-key"),
    ],
)
def test_production_loads_the_apple_revocation_key(key: str, path: str) -> None:
    boundary = Boundary("838547582458")
    env = {
        "ROAMIE_STAGE": "production",
        "AWS_REGION": "ap-south-1",
        "PGHOST": "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com",
        "PGDATABASE": "roamie_production",
        "PGUSER": "roamie_app",
        "SSM_PARAMETERS": json.dumps({key: f"/roamie/production/auth/apple/{path}"}),
    }
    assert resolve_environment(env, boundary)[key] == "synthetic-not-a-real-secret"
