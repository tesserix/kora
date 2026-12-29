# Plan: Kora in the console, and estate-wide AI usage

Status: all three phases built and committed locally; nothing pushed or deployed. AWS only (Mumbai).

## Findings

- Console = `tesserix-home/apps/console`; it reads products only through `platform-api`.
- Mark8ly: product exposes `/api/v1/platform/admin/*` on an IAM-only function URL; platform-api
  signs with SigV4; the rail comes from `packages/console-core` (`PRODUCTS`, `nav.ts`).
- AI usage page, read API and tables (migrations 0030, 0054-0056) existed. The code was removed
  in tesserix-home `19d7cf40`; its ingest was GKE (OTLP + JetStream). Tables remain.
- Gateway (`aws-foundation/shared/agentgateway`) logs request metadata to Postgres, capped at
  7 days / 25,000 rows.
- Gateway gaps: machine client id is not an explicit log attribute; Kora's feature name is not
  forwarded; `/v1/speech` calls Vertex directly and bypasses the request log; the TTS model has
  no rate.
- Kora production calls the gateway with one machine identity (`roamie-api-production`).
  The ten specialist agents are registered release candidates, not running in production.

## Phase 0: verify live (read-only)

- Gateway request_logs columns, database enabled, which Postgres hosts it.
- Which products send traffic; registry `/v0/agents` contents.
- Roamie production API: `/v1/auth/config` returns 401 today, README expects 200.

## Phase 1: AI usage (all products) - built, not deployed

- Console Lambda every 15 minutes copies gateway request metadata into `tesserix_admin`
  (`ai_usage_events` / `ai_usage_hourly`), idempotent on the log id, kept 35 days. It also
  snapshots the registry's agents (`ai_agents`).
- Platform -> AI usage: totals, trend, agents (id, name, version, model, usage), products,
  providers, models, services, guardrails, events; 24h / 7d / 30d / 35d.
- Read access: `aws-foundation/shared/agentgateway/solo/console-reader.sql`, column grants only.
  No gateway change was needed for caller identity (`agentgateway_user`).

Release order: run `console-reader.sql` as RDS admin, then deploy the console. Until the grant
runs, the collector fails and the page stays empty.

Known gaps:
- `/v1/speech` calls Vertex directly, so speech is not counted; the TTS model has no rate.
- Kora's feature name is not forwarded, and all its traffic is `roamie-api-production`,
  so its specialist agents show as idle.
- Guard blocks made in the adapter never reach the gateway log.

Cost is an estimate, not an invoice. Prompts and responses are never stored.

## Phase 2: Kora admin API - built, not deployed

- `roamie-api admin` from the same image on its own Lambda, IAM-only function URL, role
  `roamie_console` with column grants, invokable only by the platform-api role.
- `/admin/kpis`, `/admin/entities/{users,deletion-requests}`, `/admin/audit-logs`.
- Dropped: `inbox` and `health`, because the console reads neither for a product like this.

## Phase 3: Kora rail - built, not deployed

- Overview, Users, Account deletions. Audit entries join the platform audit log.
- AI usage is the platform page filtered by product, not a rail entry.
- Not included: maintenance, tenants, billing, email templates, onboarding.
- Never exposed: trip content, locations, phrasebook text, expense lines, audio, images.

## Release order

1. AI usage: run `console-reader.sql` as RDS admin, then deploy the console.
2. Kora `terraform apply` with the new image, advance both pinned job image digests, run
   `init-db`, then `migrate`. The release workflow updates only the API Lambda.
3. Put the `admin_function` URL in `ROAMIE_ADMIN.url` (tesserix-home `infra/aws/iam.ts`) and
   deploy the console. Until then the Kora pages say it is not federated.

## Later (needs a decision)

Suspend/sign out a user, complete a deletion from the console, announcements, AI budgets/alerts.
