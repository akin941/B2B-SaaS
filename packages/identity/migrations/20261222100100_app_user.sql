-- A person, whatever tenants they belong to: global, no tenant_id and no business data.
CREATE TABLE app.app_user (
  id uuid NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  -- Who the authentication port says this is (ADR-0014); both or neither.
  auth_issuer text,
  auth_subject text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_user_pkey PRIMARY KEY (id),
  CONSTRAINT app_user_email_key UNIQUE (email),
  CONSTRAINT app_user_auth_key UNIQUE (auth_issuer, auth_subject),
  -- The application normalises; this only refuses what it cannot have written.
  CONSTRAINT app_user_email_check
    CHECK (email <> '' AND email !~ '\s' AND email = lower(email COLLATE "C")),
  CONSTRAINT app_user_display_name_check CHECK (display_name <> ''),
  CONSTRAINT app_user_status_check CHECK (status IN ('active', 'disabled')),
  CONSTRAINT app_user_auth_check
    CHECK ((auth_issuer IS NULL) = (auth_subject IS NULL) AND auth_issuer <> '' AND auth_subject <> ''),
  CONSTRAINT app_user_version_check CHECK (version > 0)
);
ALTER TABLE app.app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.app_user FORCE ROW LEVEL SECURITY;
-- Sign-in looks a person up before anyone is named. What app_auth may do is in the grants.
CREATE POLICY sign_in ON app.app_user FOR ALL TO app_auth USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON app.app_user TO app_auth;
-- The policy that lets a tenant see its members needs app.membership: next migration.
REVOKE INSERT, UPDATE, DELETE ON app.app_user FROM app_runtime;
