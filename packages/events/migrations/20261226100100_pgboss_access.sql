-- Who may do what in the schema of the job queue, and the queues themselves. The tables hold the jobs
-- of every tenant. app_runtime can only add one, for the tenant and the actor of its own transaction;
-- app_queue runs the library and has nothing anywhere else.
GRANT USAGE ON SCHEMA pgboss TO app_runtime, app_queue;

-- app_runtime: which queues want an event and with what settings, and the columns publishEvent
-- writes (packages/events/src/publish.ts). It never reads a job, not even its own.
GRANT SELECT (event, name) ON pgboss.subscription TO app_runtime;
GRANT SELECT (name, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max, expire_seconds,
              retention_seconds, deletion_seconds, dead_letter, heartbeat_seconds)
  ON pgboss.queue TO app_runtime;
GRANT INSERT (id, name, data, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max,
              expire_seconds, deletion_seconds, keep_until, dead_letter, heartbeat_seconds)
  ON pgboss.job_common TO app_runtime;

-- app_queue: what the library runs with the features that packages/events/src/worker/library.ts leaves
-- on; packages/events/test/schema.db.test.ts shows that it needs each of these. No INSERT on
-- pgboss.queue and none on pgboss.subscription: queues are made by migrations alone.
GRANT EXECUTE ON FUNCTION pgboss.job_now() TO app_queue;
GRANT SELECT, UPDATE (flow_on) ON pgboss.version TO app_queue;
-- Of a queue its counters and the times it was looked at, never its settings.
GRANT SELECT, UPDATE (monitor_claim_on, monitor_on, maintain_on, deferred_count, blocked_count,
                      queued_count, ready_count, active_count, failed_count, total_count,
                      retained_count, retained_on, singletons_active, ready_history)
  ON pgboss.queue TO app_queue;
GRANT SELECT ON pgboss.subscription TO app_queue;
GRANT INSERT ON pgboss.job TO app_queue;
GRANT SELECT, INSERT, UPDATE, DELETE ON pgboss.job_common TO app_queue;
GRANT SELECT, DELETE ON pgboss.job_dependency TO app_queue;
GRANT SELECT, UPDATE (stopped_on), DELETE ON pgboss.instance TO app_queue;

ALTER TABLE pgboss.version ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.version FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.queue FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.schedule FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.subscription FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.bam ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.bam FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job_common ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job_common FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job_dependency ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.job_dependency FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.warning ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.warning FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.queue_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.queue_stats FORCE ROW LEVEL SECURITY;
ALTER TABLE pgboss.instance ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgboss.instance FORCE ROW LEVEL SECURITY;

-- The two row conditions that matter. A job says whose it is, and module code can reach any table
-- through its transaction: the database takes a job only for the tenant and the actor that the
-- transaction was opened for (app.open_tenant_transaction). The worker checks the rest.
CREATE POLICY publish_own ON pgboss.job_common FOR INSERT TO app_runtime
  WITH CHECK (
    data ->> 'tenantId' = (SELECT nullif(current_setting('app.tenant_id', true), ''))
    AND CASE data #>> '{actor,type}'
          WHEN 'human' THEN data #>> '{actor,membershipId}'
          WHEN 'agent' THEN data #>> '{actor,serviceIdentityId}'
          WHEN 'system' THEN 'system:' || (data #>> '{actor,name}')
        END = (SELECT nullif(current_setting('app.actor_id', true), ''))
  );
-- And only as `publishEvent` writes it: to a queue that has subscribed to the event, with the settings
-- of that queue. They are what keeps one job from stopping all others (a policy with a unique index,
-- retries without end, a time that a sweep cannot add to). Restrictive, so that it holds beside every
-- other policy. A setting without a value is equal to no value, and to nothing else.
--
-- And no longer than 16 KiB, measured as text and not as it is stored: a worker reads a job as text,
-- and three kilobytes in the table can be a gigabyte of it (a number of 131,072 digits is stored in
-- a few bytes, a control character is written as six). No fetch of the queue would get past such a
-- job. `publishEvent` has the same limit (src/size.ts).
CREATE POLICY publish_as_queue ON pgboss.job_common AS RESTRICTIVE FOR INSERT TO app_runtime
  WITH CHECK (octet_length(data::text) <= 16384 AND EXISTS (
    SELECT FROM pgboss.queue AS q JOIN pgboss.subscription AS s ON s.name = q.name
    WHERE q.name = job_common.name
      AND s.event = job_common.data ->> 'type'
      AND q.policy IS NOT DISTINCT FROM job_common.policy
      AND q.retry_limit IS NOT DISTINCT FROM job_common.retry_limit
      AND q.retry_delay IS NOT DISTINCT FROM job_common.retry_delay
      AND q.retry_backoff IS NOT DISTINCT FROM job_common.retry_backoff
      AND q.retry_delay_max IS NOT DISTINCT FROM job_common.retry_delay_max
      AND q.expire_seconds IS NOT DISTINCT FROM job_common.expire_seconds
      AND q.deletion_seconds IS NOT DISTINCT FROM job_common.deletion_seconds
      AND q.dead_letter IS NOT DISTINCT FROM job_common.dead_letter
      AND q.heartbeat_seconds IS NOT DISTINCT FROM job_common.heartbeat_seconds
      AND job_common.keep_until = now() + q.retention_seconds * interval '1 second'
  ));
CREATE POLICY read_settings ON pgboss.queue FOR SELECT TO app_runtime USING (true);
CREATE POLICY read_settings ON pgboss.subscription FOR SELECT TO app_runtime USING (true);

-- The library works across tenants, and it is all that this role does.
CREATE POLICY queue_worker ON pgboss.version FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.queue FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.subscription FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.job FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.job_common FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.job_dependency FOR ALL TO app_queue USING (true) WITH CHECK (true);
CREATE POLICY queue_worker ON pgboss.instance FOR ALL TO app_queue USING (true) WITH CHECK (true);

-- Migrations make queues, and one that upgrades the library may have to rewrite rows. Without these
-- the forced row-level security would let it change none, and say nothing.
CREATE POLICY migrations ON pgboss.version FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.queue FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.schedule FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.subscription FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.bam FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.job FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.job_common FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.job_dependency FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.warning FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.queue_stats FOR ALL TO app_owner USING (true) WITH CHECK (true);
CREATE POLICY migrations ON pgboss.instance FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- Jobs that failed for good or were refused. Nothing takes them out by itself; a year is long enough
-- for somebody to look.
SELECT pgboss.create_queue('dead_letter',
  '{"policy": "standard", "retentionSeconds": 31536000}'::jsonb);

-- Makes the queue of one consumer and subscribes it to its event. Called by the migration of the
-- package that has the consumer, never while the application runs: no application role may execute
-- it, nor write the tables behind it. One definition of the settings, which startWorker checks:
-- * a lease of 120 seconds, more than handling one job can take with the default limits of the gate;
-- * eight retries, about a quarter of an hour with the growing pauses, then the dead letter queue;
-- * a job that no worker takes waits for a year, one that is done is deleted after a week.
CREATE FUNCTION app.create_event_consumer(consumer text, event_type text) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF consumer IS NULL OR consumer !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' OR length(consumer) > 100 THEN
    RAISE EXCEPTION 'not the name of a consumer' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF event_type IS NULL OR event_type !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2}$' THEN
    RAISE EXCEPTION 'not the type of an event' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The library would leave a queue that is there as it is, and say nothing.
  IF EXISTS (SELECT FROM pgboss.queue WHERE name = consumer) THEN
    RAISE EXCEPTION 'this consumer has a queue already' USING ERRCODE = 'duplicate_object';
  END IF;
  PERFORM pgboss.create_queue(consumer, pg_catalog.jsonb_build_object(
    'policy', 'standard',
    'expireInSeconds', 120,
    'retryLimit', 8,
    'retryDelay', 5,
    'retryBackoff', true,
    'retryDelayMax', 300,
    'retentionSeconds', 31536000,
    'deleteAfterSeconds', 604800,
    'deadLetter', 'dead_letter'
  ));
  INSERT INTO pgboss.subscription (event, name) VALUES (event_type, consumer);
END
$$;
