import os
import uuid

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from roamie_aws_bootstrap.database import DatabaseNames, initialize_database


@pytest.fixture
def database():
    dsn = os.environ.get("ROAMIE_BOOTSTRAP_TEST_DSN")
    if not dsn:
        pytest.skip("requires an isolated PostgreSQL bootstrap test server")
    options = conninfo_to_dict(dsn)
    assert options.get("host", "").startswith(
        ("/tmp/roamie-bootstrap-test.", "127.0.0.1")
    )
    name = "roamie_test_" + uuid.uuid4().hex[:12]
    names = DatabaseNames(name, name + "_owner", name + "_app", name + "_console")

    def connect(user: str, password: str, database: str):
        return psycopg.connect(
            **{**options, "user": user, "password": password, "dbname": database},
            autocommit=True,
        )

    administrator = name + "_bootstrap"
    with psycopg.connect(dsn, autocommit=True) as root:
        root.execute(
            sql.SQL(
                "CREATE ROLE {} LOGIN NOSUPERUSER CREATEDB CREATEROLE NOINHERIT PASSWORD {}"
            ).format(
                sql.Identifier(administrator), sql.Literal("synthetic-bootstrap-only")
            )
        )
    with connect(administrator, "synthetic-bootstrap-only", "postgres") as admin:
        yield admin, connect, names


def test_shared_server_gets_an_isolated_database_and_scoped_non_superuser_roles(
    database,
):
    admin, connect, names = database
    initialize_database(
        admin,
        connect,
        names,
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
    )
    with connect(names.runtime, "synthetic-runtime-only", names.database) as runtime:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            runtime.execute("CREATE TABLE public.cannot_create (id integer)")
    row = admin.execute(
        "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=%s",
        (names.database,),
    ).fetchone()
    assert row == (names.owner,)
    for role in [names.owner, names.runtime]:
        row = admin.execute(
            "SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname=%s",
            (role,),
        ).fetchone()
        assert row == (False, False, False, False)


def test_replaying_initialization_preserves_existing_passwords(database):
    admin, connect, names = database
    initialize_database(
        admin,
        connect,
        names,
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
    )
    initialize_database(
        admin,
        connect,
        names,
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
    )
    with connect(names.runtime, "synthetic-runtime-only", names.database) as runtime:
        assert runtime.execute("SELECT current_user").fetchone() == (names.runtime,)


def test_production_never_rotates_existing_passwords(database):
    admin, connect, names = database
    passwords = (
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
    )
    initialize_database(admin, connect, names, *passwords, stage="production")
    with pytest.raises(psycopg.OperationalError):
        initialize_database(
            admin,
            connect,
            names,
            passwords[0],
            "different-password",
            passwords[2],
            stage="production",
        )
    with connect(names.runtime, "synthetic-runtime-only", names.database) as runtime:
        assert runtime.execute("SELECT current_user").fetchone() == (names.runtime,)


def test_development_realigns_leftover_roles_to_the_stored_passwords(database):
    admin, connect, names = database
    initialize_database(
        admin, connect, names, "old-owner", "old-runtime", "old-console"
    )
    initialize_database(
        admin, connect, names, "new-owner", "new-runtime", "new-console"
    )
    with connect(names.runtime, "new-runtime", names.database) as runtime:
        assert runtime.execute("SELECT current_user").fetchone() == (names.runtime,)
    with pytest.raises(psycopg.OperationalError):
        connect(names.runtime, "old-runtime", names.database)


def test_existing_unowned_roles_are_never_adopted_or_modified(database):
    admin, connect, names = database
    admin.execute(
        sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
            sql.Identifier(names.runtime), sql.Literal("synthetic-existing-only")
        )
    )
    with pytest.raises(ValueError, match="existing role belongs to another owner"):
        initialize_database(
            admin,
            connect,
            names,
            "synthetic-owner-only",
            "synthetic-runtime-only",
            "synthetic-console-only",
        )
    assert admin.execute(
        "SELECT shobj_description(oid, 'pg_authid') FROM pg_roles WHERE rolname=%s",
        (names.runtime,),
    ).fetchone() == (None,)


def test_production_caps_runtime_and_migration_connections(database):
    admin, connect, names = database
    initialize_database(
        admin,
        connect,
        names,
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
        stage="production",
    )
    for role, limit in [(names.runtime, 4), (names.owner, 2), (names.console, 2)]:
        row = admin.execute(
            "SELECT rolconnlimit, shobj_description(oid, 'pg_authid') FROM pg_roles WHERE rolname=%s",
            (role,),
        ).fetchone()
        assert row == (limit, "roamie/production")


def test_console_role_can_connect_and_create_nothing(database):
    admin, connect, names = database
    initialize_database(
        admin,
        connect,
        names,
        "synthetic-owner-only",
        "synthetic-runtime-only",
        "synthetic-console-only",
    )
    with connect(names.console, "synthetic-console-only", names.database) as console:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            console.execute("CREATE TABLE public.cannot_create (id integer)")
