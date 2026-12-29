# Kora signup alerts

After provisioning the production API and migrating its database, set the
Slack incoming webhook as a SecureString at
`/roamie/production/slack/signup-webhook` for #roamie-supports. Keep its value
out of Terraform. Use the management backend and production AWS profile
as for the API, with the separate key in production.s3.tfbackend.example.

Run `python3 -m unittest` (Python 3.13), `bash build.sh`, then
`terraform init -backend-config=production.s3.tfbackend`, `terraform test`
and inspect the plan before applying. Build requires uv. Rebuild after
changing code, dependencies or the RDS CA.

Every five minutes a private function reads up to ten committed account
inserts using a short read-only transaction. Each alert includes the display
name, masked email, account ID, UTC signup time and audit reference. PostgreSQL
masks the email before returning the row. Deleted accounts retain only the
timestamp and reference. Keep access to the support channel restricted.
The existing API database credential also has application write rights.
Updates and repeat logins do not create signup events. Allow a minute
for transactions to settle. The initial scan covers seven days.
Delivery is best effort. Very late commits behind the cursor or an outage
longer than seven days can lose events. If Slack accepts a message but
checkpoint persistence fails, the same reference can appear again.
Check Lambda Errors and the last-signup-id parameter for delivery issues.
Never clear the checkpoint to troubleshoot, as that replays recent events.
