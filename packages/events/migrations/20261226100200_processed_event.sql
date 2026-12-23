-- What a consumer has already done: written in the transaction of the effect, so that there is one
-- exactly where there is the other. Deliveries are repeated (after a crash, or an answer that never
-- came); this is what makes the second one do nothing.
-- The foreign key locks app.tenant for a moment: give up rather than hold up everybody behind us.
SET LOCAL lock_timeout = '5s';
CREATE TABLE app.processed_event (
  tenant_id uuid NOT NULL,
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT processed_event_pkey PRIMARY KEY (tenant_id, consumer, event_id),
  CONSTRAINT processed_event_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id)
);
ALTER TABLE app.processed_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.processed_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.processed_event FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- Append-only: whoever could take a row back could have an effect twice.
REVOKE UPDATE, DELETE ON app.processed_event FROM app_runtime;
