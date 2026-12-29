SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- Zitadel was retired without an export, so Kora starts fresh on Cognito and
-- no legacy accounts are linked. Both tables were only ever empty.
DROP TABLE IF EXISTS identity_links;
DROP TABLE IF EXISTS legacy_provider_links;
