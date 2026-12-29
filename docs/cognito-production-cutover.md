# Production on AWS (parked)

Status: parked until development works end to end (owner decision, 2026-12-12).

Zitadel and the GKE production cluster, including its in-cluster Postgres, have been
shut down. Production is down, and every released store build is pinned to Zitadel, so
none of them can sign in. Kora starts fresh: no existing accounts are migrated.

## Target

- **Account and region:** the Mark8ly production account (`838547582458`,
  `ap-south-1`), to be confirmed by the owner. Kora resources keep their own names,
  tags, SSM paths and IAM roles; nothing is shared with Mark8ly.
- **Identity:** `infra/aws/identity` with `environment = "production"` (see
  `production.tfvars.example`). This creates its own pool, iOS and Android clients (no
  Swagger client), Google and Apple federation, and a 30-day refresh token. A `check`
  fails the plan without both providers. Foundation's Cognito WAF
  (`/platform/waf/cognito-web-acl-arn`) can be associated with the pool.
- **Database:** aws-foundation decided on 2026-12-08 that Kora gets its own Postgres
  instance in production rather than sharing Mark8ly's. That instance is an
  aws-foundation change.
- **API:** a production stage of the SST stack in `infra/aws`, modelled on development,
  with `ROAMIE_STAGE=production`, `AUTH_PROVIDER=cognito`, `COGNITO_USER_POOL_ID`,
  `COGNITO_HOSTED_ORIGIN`, `COGNITO_IOS_CLIENT_ID`, `COGNITO_ANDROID_CLIENT_ID`,
  `COGNITO_GOOGLE_ENABLED=true` and `COGNITO_APPLE_ENABLED=true`. The API refuses the
  development pool or a missing Apple provider in production.
- **App:** a store build whose EAS `production` profile sets
  `EXPO_PUBLIC_COGNITO_ISSUER`, `EXPO_PUBLIC_COGNITO_HOSTED_ORIGIN` and the new
  `EXPO_PUBLIC_API_URL`, released with a required update.

## Provider credentials

Store as SecureStrings in the production account, through stdin and never on a command
line:

- `/roamie/production/auth/google/client-id` and `client-secret`: a production Google web
  client whose redirect URI is the `google_redirect_uri` output.
- `/roamie/production/auth/apple/services-id`, `team-id`, `key-id` and `private-key`:
  register the `apple_return_url` output on the Services ID.

## Applying identity

```sh
cd infra/aws/identity
cp production.tfvars.example production.tfvars
cp production.s3.tfbackend.example production.s3.tfbackend   # production state bucket and KMS key
terraform init -reconfigure -backend-config=production.s3.tfbackend
terraform plan -var-file=production.tfvars -out=production.tfplan   # review
terraform apply production.tfplan                                    # owner approval
```
