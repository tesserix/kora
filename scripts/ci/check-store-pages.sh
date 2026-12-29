#!/usr/bin/env bash
# The Play and App Store listings link to these; a failure here gets app updates rejected.
set -euo pipefail
origin=${1:-https://roamie-api.tesserix.app}
failed=0
for entry in "privacy|Your privacy in Kora" "account-deletion|Delete your Kora account"; do
  path=${entry%%|*}
  url="$origin/$path"
  if meta=$(curl -sS --max-time 30 --retry 2 --head -o /dev/null -w '%{http_code} %{content_type}' "$url") &&
    [[ $meta == "200 text/html"* ]]; then
    echo "ok   HEAD $url"
  else
    echo "FAIL HEAD $url ($meta)"
    failed=1
  fi
  if body=$(curl -sS --max-time 30 --retry 2 -w '\n%{http_code} %{content_type}' "$url") &&
    [[ ${body##*$'\n'} == "200 text/html"* && $body == *"${entry#*|}"* ]] &&
    [[ $path != account-deletion || $body == *'href="mailto:sales@tesserix.app?subject=Kora%20account%20deletion"'* ]]; then
    echo "ok   GET $url"
  else
    echo "FAIL GET $url (expected HTML page and deletion contact where applicable)"
    failed=1
  fi
done
exit "$failed"
