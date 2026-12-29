# AWS development

This stack is development-only. The [AI development plan](../../docs/ai-development.md)
describes the shared platform gateway and the Melbourne app shutdown workflow.
Customer AI remains disabled. The stack references the new foundation
shared VPC/RDS through `/platform/development-next/*`; it never creates or
replaces a physical RDS instance. The existing Mark8ly environment remains active
until the parallel environment is verified. All Kora consumers
use `roamie_development` on that shared instance, with separate owner/runtime roles.
See [the inventory and migration gates](../../docs/aws-migration.md).

No production deployment, database copy, schema migration or destructive action
is included in `sst deploy`. Database initialization/migrations are separately
reviewed one-off operations.

```sh
npm ci
npm test
npm run diff:development
```

The SST `foundation` phase creates only product ECR. The shared VPC/RDS is owned
by `aws-foundation/shared/development/parallel`, in its separate foundation state.
The `database` phase adds only the isolated initializer/migration tasks using the shared RDS and verified ECR image; it does not start HTTP services. Run initialization and migration only with their named approval, then select `application`. The application phase requires:

- `ROAMIE_DEPLOY_PHASE=application`
- `ROAMIE_DEV_DOMAIN=dev-roamie-api.tesserix.app`
- `ROAMIE_DEV_ZONE_ID`: its delegated Route 53 zone, owned by aws-foundation
- `ROAMIE_SHARED_RDS_ID=development-shared-postgres`
- `ROAMIE_API_IMAGE`: digest URI in development ECR `roamie-development-api`
- `RESEND_FROM`: existing verified sender
- `DEV_RECIPIENTS`: owner-only JSON allowlist in the GitHub environment secret, verified against the runtime SecureString

Supply application secrets as SSM SecureString parameters, through stdin or the
console: `/roamie/development/db/runtime-password`, `places/api-key`, `resend/api-key`, and `mail/recipient-allowlist`. The migration task alone reads `db/migration-password`.
Neither SST nor stack outputs read these values. The Lambda bootstrap fetches
only named values using its workload role; Fargate injects them through ECS SSM.

Build the existing API image first, then wrap it for AWS:

```sh
docker build --platform linux/amd64 -f docker/api.Dockerfile -t roamie-api:aws-base .
docker build --platform linux/amd64 -f docker/aws.Dockerfile \
  --build-arg ROAMIE_API_IMAGE=roamie-api:aws-base -t roamie-api:aws .
```

Publish only the verified AWS image to the development ECR repository and pass
its digest to the application phase. The native ONNX runtime requires this image
architecture to match the build. Python 3.11 is used only in the small bootstrap
because the existing pinned Debian Bookworm runtime provides that version; the
Python application services are unchanged. `uv.lock` and the hashed requirements
file pin its SDK dependencies.

Local development builds, tests, runs, pushes and direct dev deployments are
owner-authorized. Build and smoke-test the Linux image locally or on a Linux
builder. This workstation currently lacks Docker; the AWS workflow provides
the Linux build/smoke path. Never describe an untested image as ready.

```sh
uv run --project bootstrap pytest bootstrap/tests
uv run --project bootstrap ruff format --check bootstrap
uv run --project bootstrap ruff check bootstrap
uv run --project bootstrap mypy --strict bootstrap/src
```

A shared IdP remains transitional until the Cognito/mobile migration is complete.
No GCP AI service-account key or private mesh endpoint is copied or exposed.

Validated DNS details and current deployment gates are in the inventory's final
section. The foundation management account is not assigned to the current SSO
session. Do not bootstrap a second empty foundation state. Production currently
works through the Cloudflare wildcard; keep its routing intact.

The dev provider keys and owner-only allowlist have been copied and verified as
SecureStrings, and the GitHub development environment exists with a main-only
branch policy. No secret values are held in source or Terraform/Lambda plaintext
environment configuration. No credentials were rotated or originals retired.

A `database` workflow dispatch can explicitly select `initialize` or `migrate`,
with default `none`. It waits for the isolated Fargate task and requires exit 0.
Application dispatch verifies TLS, readiness, unauthenticated rejection and
public auth configuration; sign-in/user CRUD, media playback and email delivery
still require real acceptance after the backend is deployed.
