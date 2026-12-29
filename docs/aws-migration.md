# Kora AWS development migration

## Current target: parallel shared development

The owner now requires a new complete VPC and one new shared RDS for Kora,
Mark8ly and Helivanta, keeping the existing Mark8ly stack running until the new
environment is verified. The foundation source is
[`shared/development/parallel`](https://github.com/tesserix/aws-foundation/tree/main/shared/development/parallel).
The target is `development-shared-postgres` in the `development-shared` VPC,
CIDR `10.40.0.0/16`, account `737498657979`, region `ap-south-1`.
Kora uses only `/platform/development-next/network/*` and
`/platform/development-next/postgres/*`; the old metadata is not redirected.
The new VPC and RDS are created. The private encrypted micro instance is in
`ap-south-1c`, resource ID `db-3JVMXNZ43HN2PRVLUOVJWQSAQU`, with 20 GiB storage.
Minimum infrastructure sizing is applied and verified: one `db.t4g.micro`,
20 GiB storage with autoscaling disabled, single AZ, no read replica, and one
`t4g.nano` NAT. The server allows 79 connections; planned steady-state runtime
budgets total 36 across the three products, leaving administrative headroom.
Kora's initializer and separate migration task both exited successfully on
the new shared instance. Its runtime role connects using verified TLS, sees
20 public tables, and cannot connect to the Mark8ly or OpenFGA databases.
The public API is deployed at `https://dev-roamie-api.tesserix.app`.
TLS, health, database readiness and authentication configuration returned 200;
an unauthenticated `/v1/auth/me` returned 401. The Lambda now uses 256 MiB,
down from 1,024 MiB, with a measured 100 MiB peak for these checks and reserved
concurrency two. These checks do not establish authenticated journey or render
performance acceptance. Media's target is healthy, and the same public TLS,
health, database readiness and unauthenticated-rejection checks also passed for
`https://media.dev-roamie-api.tesserix.app`.

The earlier approved in-place rename completed before this plan changed. The
retained source is now `development-dbinstance`, still physical resource
`db-INTIDZYQMZQ65HSYHGPVRMOYII` in the old VPC. Its Mark8ly DSNs were refreshed
without changing credentials, and both existing API Lambdas returned database
readiness 200. The reference-only hosted refresh also succeeded, with migrations
skipped. Do not retire or repurpose this stack during the parallel build.

Kora's separate `roamie_development` database and roles, dev API hostname
`dev-roamie-api.tesserix.app`, eight-connection runtime cap and explicit AI
deferral are retained. Local dev builds/tests/runs and direct dev pushes/deploys
are owner-authorized; production and hard-to-recover operations retain their
named approval requirements. Workflow
[48003357878](https://github.com/tesserix/roamie/actions/runs/48003357878)
passed verification and rebuilt the AWS wrapper for the new RDS endpoint:

```text
737498657979.dkr.ecr.ap-south-1.amazonaws.com/roamie-development-api@sha256:ca8c92d6e343f726f7e5abe270e7dcb83d176602bae661126b1b22f1a12e4008
```

The database phase was reviewed with `sst diff --stage development` and applied
locally with `sst deploy --stage development`. Initializer task
`840e467a3039497f9fc4a48336e413c6` and migration task
`5ea5cb0617e84c2e81ae2bee95b36c0b` each exited 0. Both use the Fargate minimum
0.25 vCPU/0.5 GiB and have no idle task count. Product-isolation SQL from the
foundation repository was applied to the new clone only. The retained source
was not modified by these operations.

The reminder worker is capped at one 0.25 vCPU/0.5 GiB task. Media is capped at
one 1 vCPU/2 GiB task while render resource/deadline acceptance remains pending;
it is the remaining compute sizing candidate. The public media health probe
first reproduced a 504: the foundation-owned client group intentionally has no
HTTP ingress. The product now owns a separate ingress group allowing only its
load balancer on TCP 8080. Shared database ingress was not widened. Service
deployments wait for steady state. The development workflow runs
`bash scripts/ci/check-aws-development.sh` to verify both public origins, their
database readiness and unauthenticated rejection.

Validation for this deployment: five infrastructure configuration tests,
`tsc --noEmit`, `bash -n`, `actionlint` and `git diff --check` passed. The new
public acceptance script reproduced media's 504 before the ingress fix and
passed afterward. The final public probe used curl's Google DNS-over-HTTPS
resolver because the workstation resolver retained the pre-creation negative
answer; independent Google and Cloudflare DNS-over-HTTPS queries returned the
CloudFront addresses with 60-second TTLs. The dev issuer and project matched
the existing approved Zitadel configuration. These were read-only probes;
no user impersonation or email was involved. The owned SSM database tunnel was
closed after SQL verification. Authenticated journeys, full render performance,
parallel Mark8ly deployment and Helivanta runtime migration remain pending.

## Previous target and preparation history — 8 December 2026

Current execution status: the development ECR repository, GitHub environment,
Kora development OIDC trust, and delegated public Route 53 zone
`Z029289014MXBM429A9X7` exist. Public delegation for
`dev-roamie-api.tesserix.app` is verified. No Kora database or application
compute has been deployed. Database initialization/migration and source
commit/push are owner-approved; the shared foundation handoff/rename remains
an external prerequisite. The retained Kora client security-group parameter
is still absent. Do not bypass these guards or rename the shared instance
from this product repository.

AWS run `47982269141` passed all 74 mobile suites (1,697 tests), the three
query-parser contracts and the high/critical dependency audit, then failed
Expo's SDK package-version check. The ten affected Expo packages are aligned
with SDK 57's required patch versions. The workflow's optional `build_image`
input allows a foundation-phase image build/smoke test without touching RDS.
Use `phase=foundation`, `apply=true`, `build_image=true` to prepare the immutable
image; database and application phases retain their normal build behavior.

Preparation run [47984097518, attempt 2](https://github.com/tesserix/roamie/actions/runs/47984097518/attempts/2)
succeeded on commit `97a13fa`. All hosted verification gates, the AWS image
build/authenticated smoke test, infrastructure type checks and foundation apply
passed. The published image is:

```text
737498657979.dkr.ecr.ap-south-1.amazonaws.com/roamie-development-api@sha256:809f46dfff89f2d40abc15319529c94abd422130fb3d1723c1f5a8bab866af1b
```

Attempt 1 failed before deployment because GitHub enables immutable OIDC subjects
for Kora. Foundation commit `2dccdd7` pins
`repo:tesserix@263674381/roamie@1387237581:environment:development` in the dev
role, matching GitHub's repository OIDC settings. Four isolated Terraform trust
tests passed, including rejection of wildcard subjects and preservation of the
existing Mark8ly subject. The live dev trust was synchronized without changing
permissions; the retry authenticated successfully.

Next gate: foundation must complete its handoff/rename of physical RDS resource
`db-INTIDZYQMZQ65HSYHGPVRMOYII` to `development-dbinstance` and publish
`/platform/postgres/clients/roamie/security-group-id`. At the final preparation
check, `/platform/postgres/instance-id` still names
`mark8ly-development-dbinstance-ddaaokfm`, and the client parameter is absent.
Then deploy the database phase with the digest above, explicitly select
`initialize`, and run `migrate` as a separate selected task before the application
phase. TLS/API/non-AI end-to-end acceptance remains pending that deployment.

The owner subsequently requested renaming the existing shared physical RDS to
`development-dbinstance`, then connecting Mark8ly before continuing Kora.
The [foundation cutover plan](https://github.com/tesserix/aws-foundation/blob/feat/shared-development-postgres/shared/development/rename.md)
preserves immutable resource ID `db-INTIDZYQMZQ65HSYHGPVRMOYII`, existing data,
passwords and KMS key. This branch requires the neutral identifier in workflow
inputs and bootstrap host checks, and validates the resource ID against AWS.
It references the retained foundation-approved Kora runtime group from
`/platform/postgres/clients/roamie/security-group-id`; Kora does not create
shared RDS ingress rules or own the physical database. Do not run its database
phase before Mark8ly cutover/health, foundation ownership and the approved group
are verified. This source update is not evidence that the rename or Kora
database/application deployment has already occurred.

The owner requested AWS development first, using Lambda where compatible, with
AI remaining on GCP/Vertex. The owner subsequently chose **migrate non-AI first;
defer AI-dependent development flows**, and required all development services
to share the existing development RDS instance. No new RDS instance is created. Production cutover, production database
reads/restores, credential rotation and GKE removal are not authorized by this
development phase. No live migration has been performed.

Reference: [AWS foundation migration playbook](https://github.com/tesserix/aws-foundation/tree/main/docs/migration).
Read-only evidence below was collected from `main`, the authenticated AWS CLI and
the running GKE cluster. Repository values differ from live deployment values;
the live inventory takes precedence for the eventual copy. Image #1 was not
available in the conversation.

| Boundary | Observed value |
|---|---|
| AWS profile | `tesserix-development`, SSO; no long-lived application keys |
| AWS account / region | `737498657979` / `ap-south-1` |
| AWS principal | assumed `AWSReservedSSO_Admin_56a02e9015b54225` role |
| GCP active account / project | `unidevidp@gmail.com` / `tesseracthub-480811` |
| Kubernetes context | `gke_tesseracthub-480811_asia-south1_tesseract-prod-in-gke` |
| Source namespace | `roamie`; OCR in `document-intelligence`; gateway in `agentgateway-system` |
| Live mutations | Dev SSM provider-key copies and owner-only allowlist; GitHub development environment/configuration; scoped Kora dev OIDC trust; delegated dev DNS zone; development ECR repository. No Kora compute or database changes. |

## 1. Services

| Service | Framework | Live source | Replicas | Port / exposure | Development target |
|---|---|---|---|---|---|
| roamie-api | Rust / axum | Deployment | 2 | 8080, public through Istio/Cloudflare | Lambda Web Adapter for bounded JSON APIs |
| Memory video rendering | Rust / ffmpeg inside API | Same Deployment | Up to 2 renders/process | `/v1/memories/render` | Fargate HTTP service; preserve large uploads and responses |
| Reminder mail worker | Rust, Postgres outbox | In-process loop in API | One loop/API replica | No separate public port | One Fargate worker; never run loops in Lambda |
| Trip-planning worker | Rust, Postgres leases | Two loops/API replica | Up to 4 concurrent | Private manager calls | Deferred with AI; do not accept jobs in non-AI development |
| roamie-travel-mcp | Python / MCP | Deployment | 2 | 8080, private mesh | Deferred until AI boundary review; it is an AI tool integration |
| roamie-trip-manager | Python agent | Deployment | 2 | 8080, private mesh | Remains on GCP; unavailable to initial AWS development |
| roamie-agents | Python agents | Deployment | 2 | 8080, private mesh | Remains on GCP |
| roamie-ai | AgentGateway | Separate gateway namespace | Inventory required there | Mesh-only | Remains on GCP |
| OCR upload/job/dispatch/execution | Shared document intelligence, product scoped | Four Deployments | 2 / 2 / 1 / 2 | Private service URLs and signed uploads | Remains with deferred AI/OCR layer; no shared platform migration |
| waypoint | Istio proxy | Deployment | 1 | Mesh | No AWS application equivalent required |
| Seamless / Expedia / Open-Meteo | Python services in this repo | Not present in live `roamie` Deployment list | Not established elsewhere | Private provider integrations | Inventory owning deployments before moving; no claim they are running here |

Local caches are disposable. Memory rendering uses local temporary files and
ffmpeg; it must not rely on files surviving a task restart. The mobile wallet,
conversation and downloaded/offline models remain on-device.

Lambda buffered requests/responses are limited to 6 MB, including event envelope
and binary encoding overhead. Current routes accept 12 MiB JSON and memory
render accepts 18 MiB; base64 photos and video responses can exceed that limit.
Do not route every existing endpoint through a buffered Lambda URL. Initially
route media-capable endpoints to Fargate without reducing the existing contract.
Presigned S3 upload plus asynchronous rendering would be a later client/API change.

## 2. Data stores

| Store | Observed configuration | Consumers | Target / unresolved evidence |
|---|---|---|---|
| Kora PostgreSQL | CNPG `roamie-postgres`, 2 instances; each has 10 GiB data + 5 GiB WAL PVC | Runtime `roamie_app`; separate migration owner | A separate `roamie_development` database on the owner-confirmed existing shared development RDS instance; separate runtime and migration roles |
| Outboxes / planning queue / phrasebook | Tables in same database | API and workers | Same RDS database; retain transactions, leases, idempotency and owner predicates |
| Redis / NATS / Qdrant / Firestore | No live product workload observed; architecture contains future NATS plans | None established | Do not provision speculative replacements |
| OCR database | Separate document-intelligence product database | GCP OCR services | Deferred AI dependency |

Migrations: embedded sqlx migrations, `roamie-api migrate`; currently a separate
GitOps migration Job. Runtime TLS is `verify-full` with a CA bundle and a ten-
connection pool/process. RDS must retain verify-full and cap aggregate Lambda
concurrency/pools against database connection capacity. Never let application
roles read migration credentials. Database size, extensions, row counts, subject
mapping, require approved database inspection; the CNPG image is PostgreSQL 16.13 and both existing development RDS instances report 17.9; PVC capacity is **not** database size. Fresh dev starts with synthetic
data; production copies require separate owner approval and safety checks.

## 3. Object storage

| Bucket / owner | Exposure / consumers | Development action |
|---|---|---|
| `gs://tesseracthub-480811-roamie-db-backups-prod` | CNPG backups, private | Retain untouched; AWS has its own RDS backups |
| OCR signed-upload storage | Owned by document-intelligence; API receives signed URLs | Deferred with OCR; inventory exact buckets, retention and stored URL references before that phase |
| Offline translation models | Mobile downloads from model providers | Remain on-device/provider; no evidence of a Kora-owned live bucket |
| Memory video files | Request-scoped temporary files and returned bytes | Fargate ephemeral storage; no persistent bucket currently required |

Object counts/sizes were not read. No data has been copied and no URLs rewritten.

## 4. Async and scheduled work

Mail is a transactional Postgres outbox with provider idempotency keys and
bounded retries. Keep one development drainer with an explicit recipient
allowlist. Planning uses `FOR UPDATE SKIP LOCKED`, 120-second fenced leases,
at most three attempts and bounded expiry/cleanup. Disable planning acceptance
and workers together until the manager is reachable. No Kubernetes CronJob was
observed in the `roamie` namespace. Expo/local notifications remain on-device.
No live payment or booking executor is established.

## 5. Identity and access

AWS development uses the dedicated Cognito Lite pool `ap-south-1_1IHGnbfVY`.
Its separate browser/iOS/Android public clients use authorization code + PKCE.
Google federation uses the dedicated `roamie-development-cognito` OAuth client
in `tesseracthub-480811`; the exact Google callback is documented in
`infra/aws/identity/README.md`. Google credentials stay in dev SSM SecureStrings.

The dev API validates the pool issuer, signature, expiry, allowed `client_id`
and `token_use=access`, then verifies the matching UserInfo subject and verified
email. Swagger and mobile use Cognito's hosted endpoints and supported scopes.
Refresh tokens stay in SecureStore; a provider change clears old mobile sessions.
Cognito is the only identity provider (Zitadel code removed 2026-12-12).

**Fresh start (owner decision, 2026-12-12).** Zitadel and the GKE production cluster,
including its in-cluster database, were shut down without an export. Existing
production accounts are not migrated: every customer signs up again through Cognito,
and the account-linking tables from #200 were dropped. Production will be rebuilt on
AWS after development works end to end; see [production on AWS](cognito-production-cutover.md).

## 6. Secrets

AWS foundation explicitly supersedes the inherited OpenBao default **for this
migration**: product secrets use SSM SecureString under `/roamie/development/`.
The owner-approved exception is the shared development Resend sending key in
Secrets Manager, owned by `aws-foundation/shared/development/messaging` and
referenced via `/platform/development/messaging/resend-api-key-arn`.
Never overwrite a different value, rotate during the copy or delete originals.

| Application value | Current source / consumer | Proposed SSM suffix |
|---|---|---|
| PGPASSWORD, PGUSER | `roamie-postgres-runtime`; API and worker | `db/runtime-password`, `db/runtime-user` |
| Migration credentials | `roamie-postgres-app`; migration only | `db/migration-password`, `db/migration-user` |
| PLACES_API_KEY | `roamie-api-secrets`; OpenBao `roamie/app/roamie-api-places-key` | `places/api-key` |
| RESEND_API_KEY | Shared OpenBao `homechef/homechef-api/fe3dr-resend-api-key`, confirmed through `mark8ly-resend` | Shared dev Secrets Manager ARN; old product SSM copies are not runtime inputs |
| TRAVEL_MCP_API_KEY | OpenBao `roamie/app/roamie-mcp-api-token` | Deferred with MCP |
| OCR_KEY_SECRET | OpenBao `roamie/app/roamie-api-ocr-key` | Deferred with OCR |
| TRIP_MANAGER_* | Mounted bridge secret; API and GCP manager | Deferred; do not copy authority before boundary review |
| Agent/provider credentials | GCP agent OpenBao readers; weather key references homechef | Remain on GCP; shared ownership must be resolved before rotation |

Initially no `/roamie/` parameters existed. Places and Resend were subsequently copied unchanged and verified into their development SecureString paths. An owner-only `mail/recipient-allowlist` SecureString was also created. Values were handled only in memory/stdin, never emitted or written to files. Each consumer gets only its exact parameter ARNs. Runtime secrets must
not appear as plaintext IaC/Lambda environment values or stack outputs.

## 7. Outbound integrations

| Provider | Function | Initial AWS development behavior |
|---|---|---|
| Google Places | Nearby and destination lookup | Preserve API-key API calls over TLS; verify key restrictions support AWS NAT egress |
| FX provider | Exchange-rate lookup | Preserve existing adapter/timeouts over TLS |
| Resend | Group reminders | Shared dev Secrets Manager credential, dev recipient allowlist on every send |
| Cognito / Google | Dev sign-in / JWKS / UserInfo | Dedicated Kora dev identity; production gets its own pool |
| Vertex / Google Translation / TypeSafe | AI generation, speech, translation and review | Disabled/deferred; no direct-provider fallback |
| GCP document-intelligence | OCR, signed uploads, extraction jobs | Disabled/deferred |
| APNs / Expo / local notifications | Mobile reminders | Existing local notifications remain; no server push sender established |
| Bank / payments / booking | Planned architecture | No implementation established; do not provision or activate |

## 8. Inbound webhooks

No implemented payment, bank, booking or Resend webhook was established in the
current Rust route inventory. Card purchases are entered manually in Budget. Recheck provider dashboards before declaring none at
cutover. No provider endpoint registrations have been changed.

## 9. Domains and edge

Current public API: `roamie-api.tesserix.app`, Cloudflare-proxied Istio ingress.
All EAS profiles currently point there, including development. The validated development hostname is **`dev-roamie-api.tesserix.app`**. No Route 53 Kora zone exists yet. Cloudflare owns the active `tesserix.app` zone; production inherits its proxied wildcard CNAME to the existing tunnel. The dev hostname has valid TLS but currently returns HTTP 403 from that fallback ingress. Nested `dev.roamie-api.tesserix.app` fails TLS and a delegation beneath the production API risks creating an empty nonterminal that suppresses wildcard DNS. Use the sibling `dev-` name, not a child of the production hostname. Foundation
must own the delegated zone, with NS records in its authoritative parent.
Use regional ACM on an ALB for large media and an appropriate TLS front door for
Lambda; do not bypass authentication or expose internal routes. Do not change
production DNS or store-build configuration for development testing.

## 10. GCP-only paths and non-AI phase decisions

| Coupling | Source | Treatment |
|---|---|---|
| Exact private AI origin | `services/api/src/gateway.rs` | Preserve validation; skip AI initialization only in explicit development non-AI mode |
| Exact private manager origin | `services/api/src/trip_manager.rs` | Leave unset; reject customer planning requests rather than queue unusable jobs |
| Google application default credentials | `translation.rs`, debug `gemini.rs` | No initialization/calls in non-AI development; no service-account keys copied |
| Private OCR URLs and credentials | API startup / `ocr.rs` | Leave unset; extraction flows unavailable |
| CNPG hostname/CA | `database.rs` | RDS hostname + official regional CA, TLS verify-full |
| Istio workload identity / Registry routes | `tesserix-k8s` gateway and provider resources | Deferred AI boundary; no public bypass |
| GCP image delivery | `.github/workflows/images.yml` | AWS build/deploy pipeline required; existing production Kargo path stays intact |

**Network overlap:** AWS foundation development VPC `vpc-00fc458c02b82ce74`
is `10.20.0.0/16`. GKE pod CIDR is also `10.20.0.0/16`; services are
`10.30.0.0/20` and node subnet is `10.10.0.0/20`. Direct routed VPN/peering is
not viable without address translation or a non-overlapping network. This is
deferred by the owner's non-AI-first decision. Do not repurpose the shared VPC,
alter its CIDR or open GCP mesh services to the internet.

## 11. Observability

Current Rust logs are structured JSON; CNPG chart includes Prometheus rules.
The prepared SST config sets 14-day Lambda and two-week task log retention; AWS also needs Lambda errors/throttles/duration alarms,
RDS connections/free space, Fargate unhealthy/task-count alarms, and outbox age/
failed-work signals. Slack destination/owner and existing uptime-check ownership
are not established. No alert-delivery acceptance is claimed. Log identifiers
and outcomes only, never prompts, uploaded content, addresses or credentials.

## 12. CI/CD and implementation gates

Current: GitHub Actions tests/builds, GHCR/GAR images, Kargo/ArgoCD production
promotion. Prepared AWS configuration: SST in `infra/aws/`, an AWS bootstrap/container wrapper, ECR artifacts and a manual development workflow using GitHub OIDC through
the foundation-owned `github-deploy` role, environment `development`.

Observed role trusts **only** `repo:tesserix/mark8ly:environment:development`.
A `development` environment has now been created, restricted to the `main` branch, with an owner-only `DEV_RECIPIENTS` secret and the unchanged verified `RESEND_FROM` sender. The existing other environments remain untouched. Required foundation and GitHub environment
changes must precede a Kora CI deployment. Do not broaden trust to arbitrary
branches/repos. This machine has no Docker CLI, so Linux container build/smoke
verification must run in a suitable build environment/CI before deploy.

## 13. Compliance and copy

Review `services/api/public/privacy.html`, account-deletion copy, app-store
privacy labels and any hosting/subprocessor disclosures before production
cutover. Keep production legal copy unchanged during isolated development.
Owner approval and exact hosting/retention evidence remain required; no legal
or compliance acceptance is implied by infrastructure checks.

## Initial phase assessment (historical; current status above)

| Phase | Status | Exit evidence still needed |
|---|---|---|
| Inventory | In progress, 2026-12-08 | Validated hostname; shared Mark8ly dev RDS selected in guarded configuration; remaining provider/alert owners |
| Foundation | Not applied | Apply Kora OIDC trust and delegated dev zone; GitHub environment now configured |
| Dev infrastructure | Not deployed | Account-checked SST diff, build/smoke, private RDS, secrets, task health |
| Non-AI flows | Not verified | Sign-in, account/profile/group CRUD, FX/nearby, media render and isolated email |
| AI / OCR / planning / MCP | Explicitly deferred | Separate boundary review, authenticated transport, callback ownership |
| Cognito / native dev build | API/mobile contract switched to dedicated dev pool | Physical device acceptance and delivery of the updated native dev build remain separate; old subjects are not automatically linked |
| Prod / rehearsal / cutover / retirement | Not started | Separate named approvals and the foundation phase gates |

## Development execution and recovery checklist

1. Confirm domain and authoritative DNS owner. Add dev zone and Kora deploy
   trust in `aws-foundation`; review its plan without touching production.
2. Create a branch-protected GitHub `development` environment. Prove OIDC from
   `tesserix/roamie`, not the human admin session.
3. Validate SST account guard and diff. Stop on any resource outside development
   account `737498657979` / Mumbai or any unrelated replacement/deletion.
4. Build Linux images; smoke-test release startup, authentication, RDS TLS and
   disabled AI paths. Configure bounded Lambda concurrency and worker count.
5. Copy only required dev secrets unchanged through stdin/console, no values in
   command arguments, shell history, git or outputs. Verify exact reader IAM.
6. Review and separately approve the named **development** schema migration;
   run it in a one-off task with migration-only credentials. Start with synthetic
   data; do not read/restore production data without its specific approval.
7. Start one reminder drainer with a nonempty team allowlist. Denied recipients
   must never reach Resend, including retries/restored outbox entries.
8. Verify the dev hostname, unauthorized/foreign-user rejection, create/read/
   update groups and profiles, FX, Places, large memory render, and one
   allowlisted reminder. AI endpoints must report unavailable and enqueue no work.
9. Build a dev-only mobile artifact pointing at the confirmed hostname and
   verify sign-in, group edits, nearby/FX, memory playback and offline SOS.
10. Record artifact digest, stack outputs without secrets, migration history,
    test results, alert delivery and measured durations here.

If development checks fail, leave production DNS/data/workloads untouched.
Record the failed AWS artifact/task revision and use the last verified dev
revision through IaC. Snapshot any development data that must survive before a
separately approved deletion/replacement. No database down migrations.

Production cutover later requires a timed development rehearsal, approved
freeze/backup/copy, table-count reconciliation, URL rewrites where applicable,
all identity roles/flows, provider callbacks, alarm delivery, explicit rollback
data handling and at least seven days' soak before approved GKE removal.

## Prepared source and local verification

- `infra/aws/sst.config.ts`: development-only account guard; ECR; existing-RDS
  lookup and VPC/private checks; scoped security-group access; Lambda; media
  Fargate service; one reminder worker; separate migration Task. No RDS instance
  resource exists. A separate database preparation phase defines initialization
  and migration tasks before the HTTP services can start. Two connections/process and two Lambda concurrent executions
  cap the running application at eight connections, excluding the one-off
  migration task. Confirm capacity against other products before deployment.
- `infra/aws/bootstrap`: exact-path SSM SecureString loading with an independent
  account/region guard, no secret output, then process replacement.
- `.github/workflows/aws-development.yml`: manual diff by default; explicit apply
  on `main` through the development environment; Linux AWS container smoke check;
  never automatically runs a database migration.
- `../aws-foundation/accounts/main.tf`: prepared local addition of Kora to
  **development** OIDC trust only. It is not applied or committed.
- API: authenticated development-only AI deferral, worker disable switch, bounded
  database pools, reminder recipient allowlist. Existing deployments retain
  AI/workers and their ten-connection pool by default.

These are prepared changes, not deployed resources. Deployment still needs foundation changes through Git, management-account Terraform state access, explicit permission to commit/push the prepared changes, the named development database initialization/migration approval, Linux container verification, and real development acceptance. The Places/Resend/allowlist SecureStrings and GitHub environment are already configured.

Local checks run (2026-12-08): `cargo test --locked -p roamie-api`
(167 passed); isolated native PostgreSQL
16 migration/role/outbox/ownership suite via `cargo test --locked -p roamie-api
-- --ignored` (29 passed); `cargo fmt --all --check`;
`cargo clippy --locked --all-targets -- -D warnings`; `cargo build --locked -p
roamie-api`; 14 bootstrap pytest cases, Ruff formatting/lint and strict mypy;
3 Node deployment-guard tests; SST install and TypeScript checking; container
context policy test; shell syntax checking; foundation Terraform formatting and
validation. Container execution, live shared-RDS behavior, DNS, OIDC deployment,
mobile and alert delivery remain unverified. The development account's CloudFront response-timeout quota was subsequently
verified through its us-east-1 control-plane API: 120 seconds (`L-AECE9FA7`),
which supports the configured 95-second origin response timeout.

## Initial DNS validation and deployment gates (historical)

- Confirmed production `https://roamie-api.tesserix.app/healthz`: HTTP 200, TLS
  verification successful. Public auth configuration matches the IDs in SST.
- Development: `https://dev-roamie-api.tesserix.app`; EAS **development only** now
  points here. Preview and production EAS URLs remain unchanged.
- The prepared foundation zone is `aws_route53_zone.roamie_development_dns`,
  with `prevent_destroy`; four DNS-only NS records must be added to the existing
  Cloudflare parent after Terraform returns the actual nameservers. There is no
  change to Cloudflare apex/wildcard or any Helivanta record.
- The migration config now rejects Helivanta RDS and all non-Kora hostnames.
  Shared target: `mark8ly-development-dbinstance-ddaaokfm`; database
  `roamie_development`; owner `roamie_migration`; runtime `roamie_app`.
- The database initializer uses the shared instance's existing administrator
  secret only in a separate scoped task. It creates initial product passwords
  without overwrite, refuses unowned roles/databases, never rotates existing
  passwords, and leaves other products untouched. Tests on isolated real
  PostgreSQL exercise creation, replay, wrong credentials and foreign-role refusal.
- Foundation management account is `329930151578`. No valid management profile
  exists on this workstation, and the current `tesserix` SSO session is **not
  assigned that account**. The valid dev SSO role does not prove management state
  access. Restore the correct authorization; do not create a fresh empty
  `accounts/` state or change unrelated account resources to bypass this gate.
- No commits, pushes, database initialization/migrations, compute deployments,
  DNS changes or email sends have occurred.

Final local verification for this DNS/development update: 17 bootstrap tests
passed against isolated real PostgreSQL with a **non-superuser** administrator
(`CREATEDB CREATEROLE`), covering the RDS-specific owner-role SET permission.
Ruff formatting/lint, strict mypy, four deployment-guard tests, SST TypeScript,
GitHub actionlint, container-context policy, shell syntax, mobile TypeScript and
Expo lint passed. Mobile packages were installed from the unchanged lockfile
with lifecycle scripts disabled. No Linux container was executed on this host.

The supplied global AGENTS.md still prohibits commits/pushes without a request
and requires approval of a named database migration. Before the prepared
workflow can be published and run, obtain permission to commit/push these two
repositories and to initialize/migrate `roamie_development` on
`mark8ly-development-dbinstance-ddaaokfm`. Foundation also needs a valid
management-account session with access to the existing Terraform state.

## Owner authorization and development execution

The owner replied “done” to the specific commit/push and development database
initialization/migration request. Those actions are approved. Management SSO
assignment remains absent, so the scoped committed dev-account definitions are
applied with the authenticated development Admin role, with DNS import blocks
recorded for adoption by the existing foundation state. No management or
production resource is targeted and no replacement accounts state is created.
The Kora commit suppresses automatic push workflows to avoid the production
image publisher; the manual AWS workflow runs the full reusable CI verifier.
