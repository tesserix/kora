-- Chosen profile avatar id from the bundled Kora set; NULL means the app picks one from the subject.
ALTER TABLE accounts ADD COLUMN avatar text CHECK (avatar ~ '^[a-z][a-z-]{1,23}$');
