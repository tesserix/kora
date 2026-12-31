# Roamie production in Mumbai

This root is independent of development SST. Production is 838547582458 in
ap-south-1. The gateway and its machine identity remain in Platform 916521377677.
Use an approved production deployment session and an encrypted, access-controlled
S3 backend. Check the caller account before every operation. Keep state, plans,
provider keys and user tokens out of source control and CI logs. Cognito provider
settings can be present in the identity state.

## Delivery order

1. Plan and apply aws-foundation/shared/prod with its state owner. Check for
   two private Roamie /26 subnets, existing private routes with outbound HTTPS,
   and a Roamie client group allowed to reach the existing prod-postgres on
   5432. Stop on any RDS replacement or change to Mark8ly access. Verify the
   six-connection allowance and recent backups before initialization.
2. Configure Google and Apple with the return address
   https://roamie-production-838547582458.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse
   and native callback `roamie:/auth/callback`. Load the production
   /roamie/production/auth/google/{client-id,client-secret} and
   /roamie/production/auth/apple/{services-id,team-id,key-id,private-key}
   parameters using the approved secret channel. Use SecureString for secrets.
   Initialize ../identity with its own production backend and production.tfvars
   copied from the example. Review and apply the saved plan. Confirm the WAF
   association and both native clients.
3. In this directory initialize with `terraform init -backend-config=production.s3.tfbackend`
   using the example and the actual state bucket and key. Only on first deployment,
   use `terraform plan -target=aws_ecr_repository.api -out=repository.tfplan`
   and apply the reviewed plan. Build linux/amd64 from docker/api.Dockerfile
   and then docker/aws.Dockerfile with ROAMIE_API_IMAGE set to the first image,
   target production. Use a single-platform manifest without attestations in
   the Lambda image. Smoke-test, scan, push with a unique tag and set TF_VAR_image
   to the immutable repository URI with its sha256 digest.
4. Review `terraform plan -out=api.tfplan` and apply that saved plan with
   validated_certificate_arn unset. Keep customer traffic off this endpoint.
   Lambda is limited to two concurrent requests with two connections per pool.
   Database roles enforce four runtime and two migration connections. Monitor
   throttling, cold starts and database errors. HTTP requests have a 29 second
   function timeout. Access logs retain request IDs, route templates, status
   and duration for seven days.
5. Run only the approved database jobs in sequence. Use the exact task revision
   from the reviewed apply, cluster roamie-production-jobs, launch type FARGATE
   and network configuration from `terraform output -json job_network`. Check
   for placement failures and a zero container exit code after each task.
   Run roamie-production-init-db once to establish the isolated database and
   passwords, then roamie-production-migrate. Only initialization has access to
   the shared admin secret. Do not rotate credentials or reset a database on error.
6. Require `bash scripts/ci/check-store-pages.sh <origin>` to pass, both at
   acceptance_endpoint and on the custom domain after step 7.
   At acceptance_endpoint require 404 on /healthz and /readyz, and 401
   on /v1/auth/config without a token. Check readiness by authenticated
   Lambda invocation. Preview uses ../identity/google-preview.tfvars.example
   and the public Google login parameters bundled in apps/mobile/eas.json.
   Never ship a store build until the full Apple and Google contract is active.
   Check the issuer and Google and Apple metadata against the production pool.
   Verify /v1/auth/me rejects missing and development tokens, /internal paths
   are unrouted and both native login flows return a production access token.
   With a dedicated test account check /v1/auth/me, refresh, revocation and
   POST /v1/translate/text with synthetic input. Confirm the Platform audit
   actor is roamie-api-production and no prompt or bearer material was logged.
7. After acceptance supply the validated regional certificate ARN, review the
   domain mapping plan and switch DNS to domain_target. The generated endpoint
   is disabled in this phase. Set EXPO_PUBLIC_COGNITO_ISSUER for preview and
   production builds from /roamie/production/auth/cognito/issuer. Retest the
   custom domain and device login before releasing anything.

## Scope

The Mumbai API uses Platform chat completions for text, audio turns, OCR
review, structured extraction and trip advice. Roll out and verify the Platform
`/v1/speech` route before deploying this API. Online translations marked
`studioVoice` prefer Sulafat or Algieba through the global Vertex endpoint.
If synthesis fails, mobile clients can use a matching installed voice.
The production image includes Poppler and Tesseract
(English, Hindi, Japanese and Thai). Each request runs in a fresh subprocess
with a clean environment, a deadline and bounded input, address space and files.
OCR accepts up to five PDF pages within the Lambda request size and time limits.
Only redacted OCR evidence goes to the model. Review flags and amount checks
still apply. Unsupported languages and unreadable files require manual entry.

With Platform configured and no external manager, authenticated requests use
the in-process manager. Saved database profiles are authoritative. Places or FX
supply evidence, the gateway ranks it and a second call checks the proposed
result. Review IDs identify these application runs. Trip tiers are suggested
spending allocations, never live price quotes. Plans require dates, a budget
and up to five stays. The planning POST leases and processes its own job because
Lambda has no background worker. Check completion through the saved-job GET.
Allergy safety, live transport directions and private photo analysis are outside
this mode. The separate manager service, if configured, retains its own controls.

## Console admin function

`roamie-production-admin` runs the same image with `admin`. It serves read-only
`/admin/*` routes to the Platform API role over IAM and connects as
`roamie_console`, which cannot read trips, locations, phrasebook text or
expenses. Enable it in this order, each step approved:

1. Apply the saved plan with `TF_VAR_image` set to an image that has `admin`.
2. Advance both digests in `local.database_job_images` to that image.
3. Run `roamie-production-init-db` to create the role and its password, then
   `roamie-production-migrate`. Migrating first skips the grants silently.
4. Give `terraform output admin_function` to the console's federation settings.

The release workflow updates only the API function. Apply Terraform to move
the admin function to a newer image.

## GitHub Actions releases

Run **Roamie production API** from main. The production environment requires
one approval. Sam123ben or mahesh-sangawar can approve their own run using
**Review deployments** in GitHub. The GitHub app sends manual workflow
notifications to the private Slack channel #deploys. Check the subscription
with `/github subscribe list features` in that channel. The filter is
`workflows:{name:"Roamie production API" event:"workflow_dispatch"}`.

The default verify operation exchanges an OIDC token
and checks the account and session ARN without publishing or deploying.
The publish operation requires the immutable ECR repository from step 3.
Use its reported digest as TF_VAR_image for the initial operator deployment.
For an existing API, deploy publishes and updates only Lambda code after
the container smoke test. Record the digest for future Terraform plans.
Keep identity, database jobs, network and DNS under separate operator control.

## Mumbai preview verification

Run `node --test scripts/ci/production-readiness.test.mjs` from the repository
root. For a live canary, pipe a short-lived Google/Cognito **access token**
from a dedicated consenting test account into
`node scripts/ci/production-readiness.mjs` over standard input. Do not put a
token in a command argument, workflow log or environment file. This targets
the production hostname only. A first profile fetch creates a real account
and triggers the signup notice. The probe sends synthetic text and a Mumbai
search, which may incur Places and regional Vertex charges. It prints route,
authentication mode, status and result only. Revoke the test session after use.

The preview has limited scope. Track the following independently before any
customer release. Passing the canary alone does not establish full readiness.

| Journey | Required evidence |
| --- | --- |
| Google login | Both native clients on physical devices, PKCE, refresh, revocation and rejection of ID tokens |
| Account and groups | Cross-account isolation, stale writes, consent and deletion with disposable fixtures |
| Text and itinerary | Regional model, source language, translation, conversation review and verified Places IDs |
| Private trip manager | Manager-only specialist access, signed profile revision, live MCP evidence and both reviews |
| Voice | Microphone capture, codec validation, transcription, studio speech and device fallback |
| Signs and finances | Tenant-scoped Document Intelligence, parser isolation, redaction and typed evidence review |
| Video | Dedicated rendering capacity, bounded inputs and output delivery within client deadlines |
| Privacy | Reachable privacy and account deletion information without opening unauthenticated API methods |
| Store release | Apple provider, store policy checks and explicit release approval |

The Platform gateway and registry must stay running. Verify
`platform-agents-nightly` is disabled in Platform Mumbai. Keep the
development account sleep workflow separate. An API readiness response
only checks storage. It cannot detect a sleeping gateway or missing workers.

Database jobs use the immutable digest in `local.database_job_image`.
Keep it in ECR. A routine API release updates `TF_VAR_image` only.
To ship migrations, test the new migration image separately, review the
task revisions and obtain explicit migration approval before running them.
Never rerun database initialization as part of a code-only release.

## Extended feature checks

Use the same dedicated test account and stdin procedure with
`node scripts/ci/production-readiness.mjs --extended`. This also exercises audit
access, nearby food search, an English recording, Hindi voice generation, a one-day
itinerary and three synthetic OCR jobs. Provider calls can incur charges. The two
talk rows are typed input followed by recorded audio. The manager probe expects
400 for a missing trip identity. This only verifies the validation boundary.
Testing specialist advice requires a saved, consented test trip and separate checks.

The video probe checks editor availability only. Lambda reports editor version zero
and refuses direct rendering because even a single synthetic photo exceeded the
29-second deadline and a valid MP4 can exceed the synchronous response limit.
An extended check intentionally fails while these features are unavailable.
Keep the editor unavailable until a suitably provisioned renderer passes real
duration, output size, isolation and cleanup checks.
## Short production login domain

Production uses `login-roamie.tesserix.app`. Keep both login settings from
`../identity/production.tfvars.example` for routine deployments. The steps
below describe initial provisioning.

Keep the original Cognito return address registered throughout the rollout.
The native app still receives `roamie:/auth/callback`. The pool issuer stays the same.
Obtain production approval before making live changes.

1. Register `https://login-roamie.tesserix.app/oauth2/idpresponse` as an additional
   Google web OAuth redirect URI and Apple Services ID return URL. Add
   `login-roamie.tesserix.app` to the Apple website domains.
2. Verify the parent `tesserix.app` has a public A record. Issue and validate
   an ACM certificate covering `login-roamie.tesserix.app` in **us-east-1**
   in the production account. Set `login_certificate_arn` in the identity
   production variables and explicitly set `publish_login_domain = false` for initial setup. Review the
   identity plan for an additional domain on the existing Mumbai pool.
   Stop on any replacement. Apply the approved plan.
3. In Cloudflare create a DNS-only CNAME for `login-roamie` pointing to
   `terraform output -raw login_dns_target` from the identity root. Verify
   Cognito reports ACTIVE, DNS resolves to the target and TLS is valid.
   Test both providers with the new endpoints in a production acceptance build.
4. Keep the prefix domain active for existing builds. The current release
   constructs endpoints from its bundled host. Clients fetching configuration
   from the API need to trust the new origin before the switch.
   Keep the certificate ARN set, set `publish_login_domain = true`, review
   and apply the approved identity plan, then re-plan and deploy the production
   API to pick up the updated SSM origin. Verify `/v1/auth/config` returns
   the branded authorize and token endpoints and retest both providers on both platforms.

## Optional public glossary index

The two SQL files under `vector/` are a one-time production database operation
outside the portable SQLx migrations. Stock PostgreSQL environments do not have
pgvector. The Roamie migration login cannot install this privileged RDS extension.
Terraform still owns the network, deployment roles and database jobs. No change
to the shared instance or application credentials is required.

1. Run `bash infra/aws/production/vector/test.sh` against disposable PostgreSQL
   17 with pgvector 0.8.1. Check approval, restore point, free space, target
   database and role separation before production. Use the approved SSM
   connection with full TLS verification and stop on errors.
2. In `roamie_production` only, run `001-extension.sql` once as the RDS
   administrator. Verify version 0.8.1 in schema `roamie_vector`. Run
   `002-references.sql` once as `roamie_migration`. Each script is atomic.
   If the second fails, verify the installed extension before retrying only
   the missing step. Do not rerun database initialization.
3. Check the index is valid, that the app cannot read the table directly,
   and that the app can call `retrieval.similar_phrases` with an empty result
   before loading data. Keep the existing translation path available.
   Leave unused objects in place if retrieval is disabled.

Only independently approved public glossary IDs and passage vectors belong
here. Never copy customer phrases, transcripts or account identifiers. The
index uses normalized 384-dimensional multilingual E5 small vectors with
the revision in the table comment. Use a separate version for any model
change. The query returns up to three candidate IDs for the requested language
direction. Resolve and verify them against the approved catalogue before
use. A candidate must never replace an exact translation. This migration
does not ingest content or enable an embedding provider.

## Private embedding release and public catalogue

Run the production workflow with `publish-embeddings` and inspect its ECR scan.
Set `TF_VAR_embedding_image` to that immutable URI and `TF_VAR_image` to the
existing API digest before planning. Keep the two release digests independent.
The embedding role writes only its own logs. There is no function URL or database
access. Signed Lambda invocation stays in Mumbai. Terraform enables lookup via
`ROAMIE_GLOSSARY`. Disabling the flag restores the original translation path.

After an approved glossary review, use the operator session in Mumbai with
a boto3 Lambda client and a full TLS psycopg 3 connection as `roamie_migration`
to `roamie_production`. In `vector/`, prepare the vectors before opening the
database transaction. The application role cannot import references.

```python
import catalogue
entries = list(catalogue.rows(catalogue.terms(), lambda text: catalogue.passage(client, text)))
with connection:
    inserted = catalogue.ingest(connection, entries)
```

Verify 448 active references for eight terms across 56 language directions.
Existing rows are never overwritten. A revoked reference aborts ingestion.
Use a new ID for a changed meaning and a separate index for a model change.
Never submit traveller material to this importer. A query vector is transient
and cached by traveller in the API process for at most 30 minutes. The encoder
has no user text cache. Only glossary-eligible text misses reach it. Term and
language checks restrict prompt hints to the bundled catalogue. No candidate
is returned as a translation. The 450 ms budget includes the database query.
On a cold start the first lookup may time out and translation continues.

Deploy the API via the production workflow. Invoke the API Lambda directly
with a GET /readyz/glossary event. The fixed probe checks retrieval of the
English station term in French and has no user-supplied text. It must return
200 after warm-up. The public hostname must return 404 for this probe. Check
ordinary readiness separately. Inspect aggregate lookup latency and timeout
counts without logging prompts or vectors.

EventBridge sends one fixed public term every five minutes to reduce idle
cold starts. This produces 288 scheduled calls per day and does not guarantee
warm capacity. A worker may spend up to 90 seconds loading the model on a cold
filesystem. Never extend the customer lookup deadline to match that timeout.
