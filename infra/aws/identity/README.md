# Kora development identity

This protected stack owns Kora's separate Cognito Lite user pool, hosted login
domain and public browser/iOS/Android app clients. It runs only in development
account `737498657979`, region `ap-south-1`, with its own encrypted, locked state
key `products/roamie/development/identity.tfstate` in the existing dev backend.
Keeping identity separate from SST runtime rebuilds protects customer accounts.
No always-running compute is added.

Only authorization-code OAuth grants are enabled; public clients have no client
secret. The browser callback is restricted to the dev Swagger callback. Existing
Mark8ly Cognito pools and Kora's production identity are not managed here.

Google federation uses the dedicated `roamie-development-cognito` Google web
client in `tesseracthub-480811`, registered with this exact redirect URI:

`https://roamie-development-737498657979.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse`

Store its ID and secret in the dev SSM SecureStrings
`/roamie/development/auth/google/client-id` and
`/roamie/development/auth/google/client-secret` using stdin/in-memory APIs.
Never put credentials on command lines or in source/logs. The checked-in `google_enabled` default is true. Review/apply the plan before
deploying the runtime; API, Swagger and mobile consume the same Cognito contract.
Production retains its existing provider. Client secrets are used only between
Google and Cognito; public mobile/Swagger clients use code grants with PKCE.

The nonsecret contract is under `/roamie/development/auth/cognito/*` and includes
issuer, login/token/UserInfo/revocation endpoints, client IDs and Google status.
Cognito access-token validation must check the pool issuer, signature, expiry,
`token_use=access` and allowed client ID, then check UserInfo and verified email.
Cognito access tokens use `client_id`; do not treat the native app client ID as
an audience or accept ID tokens as API access tokens.

The stack is parameterized by `environment`; development values are the defaults.
Initialise with `terraform init -reconfigure -backend-config=development.s3.tfbackend`
(or `production.s3.tfbackend`, copied from its example). Production adds Sign in with
Apple and has no Swagger client; see `docs/cognito-production-cutover.md`.

Run `terraform fmt -check`, `terraform validate` and
`terraform test`, then review a saved real plan with
`AWS_PROFILE=tesserix-development`. Apply only reviewed dev changes. The source
protects users/clients against deletion; destructive identity changes require
their named approval and recovery plan.

## Private Swagger access

Development documentation (including root, assets and OpenAPI JSON) requires a
separate browser session from this stack's browser client. The two approved
verified Google email addresses are stored in SSM, never published as part of
the mobile discovery contract. Native iOS/Android clients remain open to every
verified customer. Browser tokens outside the documentation allowlist are also
rejected by protected API handlers, regardless of the caller's browser/Origin.

Provision the exact approved address array through stdin to
`configure_swagger.py` using the bootstrap project's locked Python environment.
It checks account `737498657979`, writes the policy to SecureString
`/roamie/development/auth/swagger/allowed-emails`, and creates the SecureString
`/roamie/development/auth/swagger/session-key` only if absent. It never decrypts
or replaces an existing signing key. Do not pass addresses or keys on command
lines, print values, or include them in source/CI artifacts. A later key rotation
is a separate approved operation.

Apply the additional exact browser callback `/docs/login/callback` before runtime
deployment; retain `/docs/oauth2-redirect.html` for Swagger's explicit API grant.
Documentation login uses S256 PKCE, a five-minute signed state/verifier cookie,
and a fifteen-minute signed session cookie. Both cookies use the `__Host-`
prefix, Secure, HttpOnly, SameSite=Lax and Path=/, with separate signing purposes.
The session contains an access token and must be treated as a credential, never
logged. Every protected documentation request rechecks signature/issuer/token
type/client, live UserInfo subject/verified email and the server allowlist.
The app enforces no-store and uses its canonical API origin for login so the
media host does not create a callback cookie on the wrong host.

The protected page's Authorize action grants API access to the same approved
browser identity; documentation cookies never replace mobile/API bearer auth.
Sign-out clears both documentation cookies and requires a same-origin POST.
Keep CloudFront caching disabled and cookie/access-token fields out of logs.

## Live acceptance — 2026-12-09

Runtime source `69653979200e91a0a0a7642cb873ff15f492d232` deployed successfully in
[AWS development run 48165327037](https://github.com/tesserix/roamie/actions/runs/48165327037).
The Lambda's resolved ECR digest matches the verified release image:
`sha256:8a6e3c9b2ef7b513168fe56afd383c6052c7bdab3101ca1631ae96e72de71ca3`.
The reviewed identity apply added only the protected browser callback. The user
pool, Google provider and native clients were not replaced or modified by it.

The exact two approved addresses are configured in the policy SecureString;
the signing key is a separate SecureString created in memory without printing
it. Both are referenced by the runtime's scoped secret configuration. Addresses
and credential values are deliberately absent from this record.

Live checks passed for API/media health, readiness and bearer-auth rejection;
root/docs redirect to sign-in, and anonymous OpenAPI/assets return 401. A real
ephemeral login-state cookie passed through CloudFront and was validated by the
callback; missing/duplicate cookies were refused. Same-origin sign-out clears
both cookies, while cross-origin sign-out is refused. The live PKCE redirect
uses the exact protected callback and Google provider. Public mobile discovery
still returns its distinct iOS/Android client IDs. Synthetic signed-token tests
prove both approved browser identities are accepted, other browser identities
are refused, and those other verified identities remain accepted on native
clients. No personal Google account was impersonated or used for acceptance.

The existing shared Google consent brand in project `tesseracthub-480811` was in
Testing, which would have restricted native sign-in to test users. With the
owner's explicit approval, its existing public policy links were saved as
`https://tesserix.app/privacy` and `https://tesserix.app/terms`, and publishing
status was changed to **In production**, **External**. This affects all OAuth
clients in that project. Existing name, homepage, contacts and scopes were
preserved. Kora requests only `openid email profile`, independently of its
server-side Swagger allowlist. Google's separate verification notice for the
shared project's broader configuration remains; no verification review was
submitted and no additional scopes were enabled by this change.
