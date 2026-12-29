"""Forward committed first-account inserts. Mask addresses before they leave PostgreSQL."""

import json
import re
import ssl
from datetime import UTC
from pathlib import Path
from urllib.request import HTTPRedirectHandler, Request, build_opener

QUERY = """
SELECT e.id, e.created_at, a.display_name,
       CASE WHEN a.email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
            THEN CASE WHEN position('@' in a.email) > 2 THEN left(a.email, 1) ELSE '' END
                 || '***@' || split_part(a.email, '@', 2)
       END AS masked_email, a.subject
FROM public.audit_events e
LEFT JOIN public.accounts a ON a.subject = e.entity_id
WHERE e.entity_type='accounts' AND e.operation='INSERT' AND e.database_actor='roamie_app'
  AND e.id > %s AND e.created_at >= now() - interval '7 days'
  AND e.created_at < now() - interval '1 minute'
ORDER BY id LIMIT 10
"""
HOST = "prod-postgres.cp20a0gocbpb.ap-south-1.rds.amazonaws.com"
ROOT = "/roamie/production/"
CHECKPOINT = ROOT + "slack/last-signup-id"


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def post(webhook, text):
    if not re.fullmatch(
        r"https://hooks\.slack\.com/services/T0B389964N6/[A-Z0-9]+/[\w-]{18,}", webhook
    ):
        raise ValueError("Unexpected Slack destination")
    req = Request(
        webhook,
        json.dumps({
            "text": "New Kora signup · Production",
            "blocks": [{"type": "section", "text": {"type": "plain_text", "text": text}}],
            "unfurl_links": False,
            "unfurl_media": False,
        }).encode(),
        {"Content-Type": "application/json"},
    )
    with build_opener(RejectRedirects).open(req, timeout=4) as result:
        if result.status != 200 or result.read(8).strip() != b"ok":
            raise RuntimeError("Slack rejected notice")


def deliver(rows, last, send, save):
    for event, timestamp, name, masked_email, account in rows:
        if event <= last:
            continue
        when = timestamp.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        display = " ".join(
            word for word in (name or "").split() if "@" not in word and "<!" not in word
        )
        identifier = account if account and "@" not in account else None
        send(
            "🎉 New Kora signup · Production\n"
            f"Display name: {display or 'Not available'}\n"
            f"Email: {masked_email or 'Not available'}\n"
            f"Account ID: {identifier or 'Not available'}\n"
            f"Signed up (UTC): {when}\n"
            f"Reference: #{event}"
        )
        save(event)
        last = event


def handler(event, context):
    import boto3
    import pg8000.dbapi

    try:
        if not context.invoked_function_arn.startswith(
            "arn:aws:lambda:ap-south-1:838547582458:function:roamie-production-signups"
        ):
            raise RuntimeError("Unexpected execution identity")
        ssm = boto3.client("ssm")

        def read(key):
            return ssm.get_parameter(Name=key, WithDecryption=True)["Parameter"][
                "Value"
            ]

        try:
            cursor = int(read(CHECKPOINT))
        except ssm.exceptions.ParameterNotFound:
            cursor = 0
        conn = pg8000.dbapi.connect(
            host=HOST,
            user="roamie_app",
            database="roamie_production",
            password=read(ROOT + "db/runtime-password"),
            timeout=4,
            ssl_context=ssl.create_default_context(
                cafile=str(Path(__file__).with_name("rds-ca.pem"))
            ),
        )
        try:
            cur = conn.cursor()
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute(QUERY, (cursor,))
            rows = cur.fetchall()
        finally:
            conn.close()
        if rows:
            url = read(ROOT + "slack/signup-webhook")

            def save(value):
                ssm.put_parameter(
                    Name=CHECKPOINT, Value=str(value), Type="String", Overwrite=True
                )

            deliver(rows, cursor, lambda text: post(url, text), save)
        return {"sent": len(rows)}
    except Exception:  # noqa: BLE001 - prevent SDK errors from logging credentials
        raise RuntimeError("Signup notification delivery failed") from None
