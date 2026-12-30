import json
import os
import secrets
from collections.abc import Callable
from dataclasses import dataclass

import psycopg
from psycopg import sql

from .bootstrap import (
    ACCOUNTS,
    PRODUCTION_HOST,
    PRODUCTS,
    AwsBoundary,
    resolve_environment,
)


@dataclass(frozen=True)
class DatabaseNames:
    database: str
    owner: str
    runtime: str
    console: str

    @classmethod
    def for_stage(cls, stage: str) -> "DatabaseNames":
        product = PRODUCTS[stage]
        return cls(
            product + "_" + stage,
            product + "_migration",
            product + "_app",
            product + "_console",
        )


Connector = Callable[[str, str, str], psycopg.Connection[tuple[object, ...]]]


def initialize_database(
    admin: psycopg.Connection[tuple[object, ...]],
    connect: Connector,
    names: DatabaseNames,
    owner_password: str,
    runtime_password: str,
    console_password: str,
    *,
    stage: str = "development",
) -> None:
    if stage not in ACCOUNTS:
        raise ValueError("unsupported database stage")
    marker = PRODUCTS[stage] + "/" + stage
    admin.execute("SELECT pg_advisory_lock(hashtext(%s))", (marker + "/bootstrap",))
    try:
        roles = [
            (names.owner, owner_password),
            (names.runtime, runtime_password),
            (names.console, console_password),
        ]
        for role, _ in roles:
            row = admin.execute(
                "SELECT shobj_description(oid, 'pg_authid'), rolsuper, rolcreatedb, "
                "rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname=%s",
                (role,),
            ).fetchone()
            if row is not None and row != (marker, False, False, False, False, False):
                raise ValueError(
                    "existing role belongs to another owner or has unsafe privileges"
                )
        row = admin.execute(
            "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=%s",
            (names.database,),
        ).fetchone()
        if row is not None and row != (names.owner,):
            raise ValueError("existing database belongs to another owner")
        for role, password in roles:
            exists = admin.execute(
                "SELECT 1 FROM pg_roles WHERE rolname=%s", (role,)
            ).fetchone()
            if exists is None:
                admin.execute(
                    sql.SQL(
                        "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                        "NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD {}"
                    ).format(sql.Identifier(role), sql.Literal(password))
                )
                admin.execute(
                    sql.SQL("COMMENT ON ROLE {} IS {}").format(
                        sql.Identifier(role), sql.Literal(marker)
                    )
                )
            elif stage == "development":
                # Dev is rebuilt from scratch; SSM holds the only copy, so realign leftover roles.
                admin.execute(
                    sql.SQL("ALTER ROLE {} PASSWORD {}").format(
                        sql.Identifier(role), sql.Literal(password)
                    )
                )
            else:
                with connect(role, password, "postgres") as verification:
                    verification.execute("SELECT 1")
            if stage == "production":
                limit = 4 if role == names.runtime else 2
                admin.execute(
                    sql.SQL("ALTER ROLE {} CONNECTION LIMIT {}").format(
                        sql.Identifier(role), sql.Literal(limit)
                    )
                )
        current = admin.execute("SELECT current_user").fetchone()
        if current is None or not isinstance(current[0], str):
            raise ValueError("database administrator identity is required")
        admin.execute(
            sql.SQL("GRANT {} TO {} WITH SET TRUE").format(
                sql.Identifier(names.owner), sql.Identifier(current[0])
            )
        )
        if row is None:
            admin.execute(
                sql.SQL("CREATE DATABASE {} OWNER {}").format(
                    sql.Identifier(names.database), sql.Identifier(names.owner)
                )
            )
        admin.execute(
            sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(
                sql.Identifier(names.database)
            )
        )
        for role, _ in roles:
            admin.execute(
                sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                    sql.Identifier(names.database), sql.Identifier(role)
                )
            )
        with connect(names.owner, owner_password, names.database) as owner:
            owner.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
    finally:
        admin.execute(
            "SELECT pg_advisory_unlock(hashtext(%s))", (marker + "/bootstrap",)
        )


def main() -> None:
    import boto3
    from botocore.config import Config

    env = resolve_environment(os.environ, AwsBoundary())
    host = env.get("PGHOST", "")
    stage = env["ROAMIE_STAGE"]
    expected_host = (
        PRODUCTION_HOST
        if stage == "production"
        else "development-shared-postgres.cjyq4ycy6k97.ap-south-1.rds.amazonaws.com"
    )
    if host != expected_host:
        raise ValueError(f"a known shared {stage} database is required")
    secret_arn = env.get("SHARED_DB_ADMIN_SECRET_ARN", "")
    if not secret_arn.startswith(
        f"arn:aws:secretsmanager:ap-south-1:{ACCOUNTS[stage]}:secret:"
    ):
        raise ValueError(f"a {stage} administrator secret is required")
    config = Config(
        connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2}
    )
    store = boto3.client("ssm", region_name="ap-south-1", config=config)
    manager = boto3.client("secretsmanager", region_name="ap-south-1", config=config)
    admin_secret = json.loads(
        manager.get_secret_value(SecretId=secret_arn)["SecretString"]
    )
    if not isinstance(admin_secret, dict) or not all(
        isinstance(admin_secret.get(key), str) and admin_secret[key]
        for key in ["username", "password"]
    ):
        raise ValueError("invalid database administrator secret")
    passwords: dict[str, str] = {}
    for name in ["migration-password", "runtime-password", "console-password"]:
        path = f"/{PRODUCTS[stage]}/{stage}/db/" + name
        try:
            parameter = store.get_parameter(Name=path, WithDecryption=True)["Parameter"]
        except store.exceptions.ParameterNotFound:
            generated = secrets.token_urlsafe(36)
            try:
                store.put_parameter(
                    Name=path, Value=generated, Type="SecureString", Overwrite=False
                )
            except store.exceptions.ParameterAlreadyExists:
                pass
            parameter = store.get_parameter(Name=path, WithDecryption=True)["Parameter"]
        if parameter.get("Type") != "SecureString" or not parameter.get("Value"):
            raise ValueError("existing database password must be SecureString")
        passwords[name] = parameter["Value"]

    def connect(
        user: str, password: str, database: str
    ) -> psycopg.Connection[tuple[object, ...]]:
        return psycopg.connect(
            host=host,
            port=5432,
            user=user,
            password=password,
            dbname=database,
            sslmode="verify-full",
            sslrootcert=env["PGSSLROOTCERT"],
            connect_timeout=10,
            autocommit=True,
            options="-c statement_timeout=30000 -c lock_timeout=5000",
        )

    with connect(
        admin_secret["username"], admin_secret["password"], "postgres"
    ) as admin:
        initialize_database(
            admin,
            connect,
            DatabaseNames.for_stage(stage),
            passwords["migration-password"],
            passwords["runtime-password"],
            passwords["console-password"],
            stage=stage,
        )
    print("Kora database and scoped roles initialized; no existing password rotated")
