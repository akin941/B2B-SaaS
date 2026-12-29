-- The tables of the authentication library (ADR-0026), as its own generator wrote them for
-- better-auth 1.7.31, plus the schema, row-level security and grants. The library never migrates;
-- packages/identity/test/auth-schema.db.test.ts compares these tables with what it expects.
-- Nobody but app_auth reaches this schema, and nothing here says what a person may do.
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO app_auth;

CREATE TABLE auth."user" (
  "id" text NOT NULL PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL,
  "image" text,
  "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE auth."session" (
  "id" text NOT NULL PRIMARY KEY,
  "expiresAt" timestamptz NOT NULL,
  "token" text NOT NULL UNIQUE,
  "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE
);
CREATE TABLE auth."account" (
  "id" text NOT NULL PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope" text,
  "password" text,
  "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamptz NOT NULL,
  -- Ours, not the generator's: one account is one way to sign in.
  CONSTRAINT account_provider_key UNIQUE ("providerId", "accountId")
);
CREATE TABLE auth."verification" (
  "id" text NOT NULL PRIMARY KEY,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX "session_userId_idx" ON auth."session" ("userId");
CREATE INDEX "account_userId_idx" ON auth."account" ("userId");
CREATE INDEX "verification_identifier_idx" ON auth."verification" ("identifier");

-- A role that is granted something here by mistake still sees no row, and with row-level security
-- PostgreSQL leaves the values of a refused row (a token, a hash) out of its error.
ALTER TABLE auth."user" ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth."user" FORCE ROW LEVEL SECURITY;
ALTER TABLE auth."session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth."session" FORCE ROW LEVEL SECURITY;
ALTER TABLE auth."account" ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth."account" FORCE ROW LEVEL SECURITY;
ALTER TABLE auth."verification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth."verification" FORCE ROW LEVEL SECURITY;
-- Every row: the session and the credential are what says who the person is.
CREATE POLICY pre_login ON auth."user" FOR ALL TO app_auth USING (true) WITH CHECK (true);
CREATE POLICY pre_login ON auth."session" FOR ALL TO app_auth USING (true) WITH CHECK (true);
CREATE POLICY pre_login ON auth."account" FOR ALL TO app_auth USING (true) WITH CHECK (true);

-- A credential is made and taken back as a whole: deleting the user takes the rest with it.
GRANT SELECT, INSERT, DELETE ON auth."user" TO app_auth;
GRANT SELECT, INSERT ON auth."account" TO app_auth;
-- Of a session only the time it was last used changes.
GRANT SELECT, INSERT, DELETE, UPDATE ("updatedAt") ON auth."session" TO app_auth;
-- Nothing on auth."verification": no feature that needs it is switched on.
