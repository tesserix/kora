SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- A traveller's own trips, synced from the phone. The trip itself stays a
-- document owned by the app's trip contract; the server keeps the latest
-- version and a revision so two phones cannot silently overwrite each other.
-- Deleting a trip keeps a tombstone so other phones learn about it.
CREATE TABLE personal_trips (
 subject text NOT NULL REFERENCES accounts(subject) ON DELETE CASCADE,
 trip_id text NOT NULL CHECK (length(trip_id) BETWEEN 1 AND 120 AND trip_id !~ '[[:cntrl:]]'),
 revision uuid NOT NULL,
 body jsonb NOT NULL CHECK (jsonb_typeof(body)='object' AND pg_column_size(body)<=524288),
 deleted boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (subject,trip_id)
);
CREATE INDEX personal_trips_updated ON personal_trips(subject,updated_at);

-- Handwritten notes on a trip day's page.
CREATE TABLE personal_journal_notes (
 subject text NOT NULL REFERENCES accounts(subject) ON DELETE CASCADE,
 id uuid NOT NULL,
 trip_id text NOT NULL CHECK (length(trip_id) BETWEEN 1 AND 120 AND trip_id !~ '[[:cntrl:]]'),
 day integer NOT NULL CHECK (day BETWEEN 0 AND 365),
 text text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 2000),
 written_at timestamptz NOT NULL,
 deleted boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (subject,id)
);
CREATE INDEX personal_journal_notes_trip ON personal_journal_notes(subject,trip_id,day);

-- The personal wallet: home currency, budget and own expenses, as one document.
CREATE TABLE personal_wallets (
 subject text PRIMARY KEY REFERENCES accounts(subject) ON DELETE CASCADE,
 revision uuid NOT NULL,
 body jsonb NOT NULL CHECK (jsonb_typeof(body)='object' AND pg_column_size(body)<=524288),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER capture_audit AFTER INSERT OR UPDATE OR DELETE ON personal_trips
 FOR EACH ROW EXECUTE FUNCTION capture_roamie_audit();
CREATE TRIGGER capture_audit AFTER INSERT OR UPDATE OR DELETE ON personal_journal_notes
 FOR EACH ROW EXECUTE FUNCTION capture_roamie_audit();
CREATE TRIGGER capture_audit AFTER INSERT OR UPDATE OR DELETE ON personal_wallets
 FOR EACH ROW EXECUTE FUNCTION capture_roamie_audit();

-- The app never hard-deletes; rows go when the account is erased.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='roamie_app') THEN
  GRANT SELECT, INSERT, UPDATE ON personal_trips, personal_journal_notes, personal_wallets TO roamie_app;
  REVOKE DELETE ON personal_trips, personal_journal_notes, personal_wallets FROM roamie_app;
 END IF;
END $$;
