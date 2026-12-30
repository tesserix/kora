#!/usr/bin/env bash
set -euo pipefail

for base in https://dev-roamie-api.tesserix.app; do
  for path in /healthz /readyz; do
    status=$(curl --fail --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base$path")
    test "$status" = 200
  done
  status=$(curl --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base/v1/auth/me")
  test "$status" = 401
done
for base in https://dev-roamie-api.tesserix.app; do
  for path in / /docs /docs/; do
    status=$(curl --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base$path")
    test "$status" = 303
  done
  for path in /openapi.json /docs/swagger-ui-bundle.js /docs/swagger-ui.css /docs/oauth2-redirect.html /docs/oauth2-redirect.js; do
    status=$(curl --silent --show-error --max-time 110 -o /dev/null -w '%{http_code}' "$base$path")
    test "$status" = 401
  done
done
echo 'PASS: development API TLS, health, readiness and authentication'
