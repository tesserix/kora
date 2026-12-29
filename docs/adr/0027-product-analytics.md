# ADR 0027: Product analytics

Kora had no view of activation, feature use or failures. The mobile app sends
events to its own PostHog EU project. Only builds that call the production API
carry the key, and every event is tagged `environment: production`.

- `apps/mobile/src/lib/analytics.ts` is the only sender. Events carry the account
  id and enum codes, never content, names, emails or coordinates.
- No session replay, touch autocapture or surveys. The project discards IPs.
- The project key is write-only and public, so it sits in `eas.json`. A build
  without it sends nothing.
- Account deletion must also delete the PostHog person for that account id.
- Store declarations (App Store privacy labels, Play Data safety) must list
  product interaction and user id before a build with analytics is released.
