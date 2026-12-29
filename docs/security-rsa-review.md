# Database dependency security review — 2026-12-08

Owner: Kora maintainers. SQLite exception review expires 2027-01-07 (30 days).

SQLx was upgraded to 0.9.1. RSA and the old webpki-roots shim are removed from
Cargo.lock, and both previous advisory ignores are removed. JSON, URL and QUIC
packages are updated to the patched versions reported by the release audit.

The latest SQLx release still records its **disabled** SQLite driver's
`libsqlite3-sys` 0.30.1 in Cargo.lock. RUSTSEC-2026-0459 is the sole remaining
exception: no SQLite driver is reachable in any workspace feature/target graph.
Kora's server supports PostgreSQL only. This does not establish that SQLite
itself is fixed. Enablement of SQLite invalidates the exception and fails CI.

Review command actually run:

```sh
cargo tree --locked --workspace --all-features --target all --edges normal,build,dev --prefix none
```

Neither `rsa` nor `libsqlite3-sys` appears. `check-unused-sqlite.sh` verifies this
reachability invariant and the 30-day review deadline; cargo-audit still checks
all other advisories without exceptions. `check-rsa-dependency.sh` retains its
runtime RSA guard, and the independent patched webpki-roots check remains active.
PostgreSQL migration, ownership and runtime-role tests must pass with SQLx 0.9.1.
