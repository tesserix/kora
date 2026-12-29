# Kora: architecture (MVP 0–2)

## Implementation boundary

The diagrams and detailed flows below describe the original target architecture,
including planned streaming speech, bank ingestion, notifications and emergency-data
updates. They are not a claim that those integrations are running.

The current app uses social customer authentication, a Rust API and PostgreSQL.
Accounts, shared trip records, audit history and personal travel preferences have
server-side storage. The mobile wallet and conversation state remain local and
account-scoped. Trip-manager requests use the saved profile revision, not a trusted
client snapshot. See [customer identity](adr/0006-customer-identity-and-audit.md),
[database runtime](adr/0005-cnpg-runtime.md) and [manager identity](trip-manager-identity.md).

The [historical delivery plan](archive/2026-09-25/delivery-plan.md) records the original
release priorities. Bank linking and financial automation are independently gated;
payments, transfers and booking execution remain deferred.

## API abuse controls

Apply `202612240001_request_limits.sql` before deploying the API. The migration
adds an independent table. Older binaries can leave it in place. A missing
table or unavailable database returns 503 on protected routes. Only local
debug runs without a configured database keep customer counters in memory.

The [API limiter](../services/api/src/rate_limit.rs) uses continuously refilling
buckets. These are initial settings to review against observed 429 responses.
Each row has independent capacity unless endpoints share a row.

| Scope | Burst | Time to regain one request |
| --- | ---: | ---: |
| Source network per process, excluding health and readiness | 60 | 250 ms |
| Docs login and public auth configuration per network per process | 15 | 2 s |
| Failed or pending customer API authentication per network per process | 10 | 6 s |
| Customer group joins across all groups | 5 | 12 s |
| Customer group creation | 4 | 15 s |
| Customer account deletion requests | 3 | 60 s |
| Customer planning, trip manager and rendering | 4 | 10 s |
| Customer Talk turns and text translation | 12 | 1.5 s |
| Customer speech synthesis | 12 | 1.5 s |
| Customer sign, receipt and statement scans | 6 | 5 s |
| Other customer GET requests | 40 | 500 ms |
| Other customer requests | 20 | 1 s |
| Invitations per sender | 10 | 3 min |
| Invitations per sender and recipient pair | 1 | 1 hour |
| Invitations per recipient across senders | 5 | 1 hour |

Network limits use the socket peer or Lambda Web Adapter's invocation context
and group IPv6 addresses by /64. They reset with each process. API Gateway
and Cognito retain their own controls. Kora cannot count sign-in attempts
that go directly to the identity provider.

PostgreSQL shares verified customer and invitation limits across instances.
Each row contains a scoped SHA-256 digest and refill time. Accepted requests
periodically prune fully replenished rows older than an hour. Invitation
counters commit with the group change. Replaying the same successful command
does not send another invitation. Email reminders retain separate cooldowns.

A rejected request returns HTTP 429 with `error=rate_limited`, `Cache-Control:
no-store` and a conservative `Retry-After` in seconds. Wait before retrying.
A spoken turn and its translated playback use separate buckets.

## Target shape

```
Expo app (iOS/Android)
   │  HTTPS + WebSocket (Talk streaming)
   ▼
roamie-api (Rust, axum + tokio, modular monolith)
   ├── talk      → ai gateway → Speech-to-Text v2 (Chirp, auto language) → Gemini → Text-to-Speech
   ├── wallet    → aggregator adapter (Basiq | Plaid | TrueLayer | Setu), FX, budget engine
   ├── nearby    → Google Places API (New), ranking by profile + budget
   ├── sos       → versioned emergency dataset (also bundled in the app)
   ├── profile   → language, trip, diet, nationality, contacts
   └── notify    → Expo push
   │
   ├── PostgreSQL (CNPG), with the schema in tesserix-k8s db-schema-bootstrap
   └── NATS JetStream (transaction.ingested → budget evaluation → alert)

MVP 2: roamie-agents (Python, ADK base image) ──MCP──▶ roamie-api tools
```

- **One Rust service** (axum, tokio, sqlx) for MVP 0–1, chosen for low latency on the Talk
  path and a small memory footprint. Modules own their tables. A module is split into a
  separate service only when it has a different scaling or failure profile.
- **Social customer identity.** Native Cognito app clients use authorization code + PKCE.
  The API verifies access tokens and UserInfo; refresh tokens remain in SecureStore.
  Google is offered on both platforms and Apple on iOS. App Attest/Play Integrity and
  customer abuse limits are separate backlog work. Any future bank consent must be
  bound to the verified customer.
- **Delivery** follows the house path of CI → GHCR → GAR → Kargo → ArgoCD. Schemas live
  in this repository under `services/api/migrations`; infrastructure is managed through
  the owning GitOps repository. Migration and production rollout are separate actions.

## Vertex AI gateway

Every model call goes through one `ai` module in roamie-api:

- Workload identity to Vertex AI in `asia-south1`, with no keys in the app
- Model IDs and prompt versions set in config and pinned per release
- Per-user rate limits, a per-trip cost meter, and a timeout on every call, with a typed
  fallback
- Structured output (JSON schema) for anything code consumes, such as receipts and ranking
  reasons
- No PII in prompts beyond what the task needs. Conversation audio is never retained
  server-side.

MVP 2 agents reuse this gateway's policies through ADK's Vertex integration and reach
Kora data **only through MCP tools**, never through direct DB access.

## Spoken translation

Hands-free conversation keeps automatic language detection. The native recorder
uses 100 ms decisions, retains 400 ms before the first voice frame and ends a
turn after 500 ms of silence for short replies, 600 ms normally or 800 ms
after an internal pause. Fallback recorders retain their original thresholds.
A native turn posts a JSON metadata line and a losslessly gzipped PCM WAV as
`application/octet-stream` on the existing authenticated endpoint. The API
bounds expansion and validates the exact WAV layout before speech detection.
Legacy clients continue to send JSON. Deploy the API before the mobile build.

When both languages are selected, Live input lets a tap-to-talk user pick the
speaker and stream microphone samples to the installed device recognizer.
Partial transcripts stay local. Only a final result proceeds through the
consented translation flow. This path has no pitch information for voice
matching. Users can select a voice or use automatic conversation instead.

```
recording or final text → recognition / language detection → translation
                                                          ├─ independent review
                                                          └─ optional first clip
accept → release translation and available clip → play while fetching the rest
review → show a warning and text without automatic speech
retake or review error → discard speculative speech
```

The two futures share one request lifetime. This avoids a durable workflow,
stored audio and per-turn orchestration charges. Requested playback consumes
the same customer speech quota as replay. The server allows up to six seconds
for preparation. This can delay text display on a spoken turn. If preparation
fails, the verified text can still use normal playback. The client limits
lookahead to one continuation and suppresses replay after audible speech.

The AWS HTTP API buffers each response. Long, punctuated translations can
start after the first approved sentence. Short or unbroken phrases still
require a complete clip. No permanent socket or additional region is needed.
Measure the API's `conversation stages` and `talk turn timing` events alongside
gateway duration and status. These omit user content. They exclude device
capture, upload and speaker startup. Compare end-of-speech to first audible
sample on real phones before setting a latency target.

## Flow: spend to alert

```
aggregator webhook / receipt / manual ─▶ normalise (amount_minor int64, currency, FX-at-date)
   ─▶ dedupe (provider txn id | receipt hash) ─▶ JetStream transaction.ingested
   ─▶ budget engine: recompute totals, evaluate 50/80/100% per budget+category
   ─▶ alert emitted once per (budget, category, threshold) ─▶ Expo push
```

- Money is always stored as integer minor units, with no floats. The FX rate is stored
  with the transaction and is never recomputed after the fact.
- Aggregator tokens are held server-side in Secret Manager or KMS. They are read-only
  consents with an expiry and can be revoked from the app.
- Only transactions dated within the trip window are counted by default. The user can
  include or exclude individual transactions.

## Flow: Nearby

- Places search runs through roamie-api, which keeps the API key off the device and
  caches results briefly by location cell.
- Ranking is deterministic: hard filters come first (open now, allergy exclusions where
  known, and the price ceiling from the remaining daily budget), then a score. Gemini only
  writes the short *why it matches* line from structured fields.

## Flow: SOS

- The `emergency-numbers` dataset is a versioned JSON file with an ISO country code,
  service type, number, source URL, and `verified_at` for each entry. Changes go through
  PR review.
- The app bundles the latest dataset and refreshes it in the background. The SOS screen
  never waits on the network.
- Embassy lookup is keyed by (nationality, current country).
