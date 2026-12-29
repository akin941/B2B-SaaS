-- contract: 20261222100200_membership.sql covers table app.membership; column app.membership.version; column app.membership.created_at; column app.membership.updated_at -- app_auth reads only the columns the sign-in look-up and its policies use
-- A column added to app.membership is the pre-login role's only once it is granted by name.
REVOKE SELECT ON app.membership FROM app_auth;
GRANT SELECT (id, tenant_id, user_id, type, status) ON app.membership TO app_auth;
