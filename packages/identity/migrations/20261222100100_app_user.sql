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
  -- Printable ASCII without a space, in lower case: other letters fold to these in a comparison.
  CONSTRAINT app_user_email_check
    CHECK (email COLLATE "C" ~ '^[!-~]+$' AND email = lower(email COLLATE "C")),
  CONSTRAINT app_user_display_name_check CHECK (display_name <> ''),
  CONSTRAINT app_user_status_check CHECK (status IN ('active', 'disabled')),
  CONSTRAINT app_user_auth_check
    CHECK ((auth_issuer IS NULL) = (auth_subject IS NULL) AND auth_issuer <> '' AND auth_subject <> ''),
  CONSTRAINT app_user_version_check CHECK (version > 0)
);
ALTER TABLE app.app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.app_user FORCE ROW LEVEL SECURITY;
-- Before anyone is named, sign-in looks a person up or adds one. It changes only the person its
-- transaction was opened for, and neither the key nor the address.
CREATE POLICY look_up ON app.app_user FOR SELECT TO app_auth USING (true);
CREATE POLICY sign_up ON app.app_user FOR INSERT TO app_auth WITH CHECK (true);
CREATE POLICY own_account ON app.app_user FOR UPDATE TO app_auth
  USING (id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid))
  WITH CHECK (id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid));
-- Column by column for both roles, so that a column added later is nobody's until it is granted.
GRANT SELECT (id, email, display_name, status, auth_issuer, auth_subject, version),
      INSERT (id, email, display_name, status, auth_issuer, auth_subject, version),
      UPDATE (status, auth_issuer, auth_subject, version, updated_at)
  ON app.app_user TO app_auth;
-- How a person signs in is no tenant's business. The policy that shows a tenant its members needs
-- app.membership: next migration.
REVOKE SELECT, INSERT, UPDATE, DELETE ON app.app_user FROM app_runtime;
GRANT SELECT (id, email, display_name, status) ON app.app_user TO app_runtime;
