-- Non-production only. Requires a pre-existing native run with at least
-- two committed transitions. Re-send its earliest event and roll back.
BEGIN;
DO $test$
DECLARE
  old_event public.observation_events_raw%ROWTYPE;
  original_ordinal bigint;
  result jsonb;
  before_rows jsonb;
  after_rows jsonb;
  pass integer;
BEGIN
  SELECT r.* INTO STRICT old_event
  FROM public.observation_events_raw r
  JOIN public.observation_ingest_cursors c USING (run_id, source_system)
  JOIN public.observation_source_bindings b
    ON b.source_id = r.accepted_source_id AND b.enabled
    AND b.source_repository = r.source_repository
    AND (b.sha_policy = 'ANY_SIGNED' OR b.source_sha = r.source_sha)
  WHERE r.source_system = 'gwc' AND r.projection_status = 'COMMITTED'
    AND r.source_sequence < c.last_sequence
  ORDER BY r.run_id, r.source_sequence LIMIT 1;
  PERFORM pg_advisory_xact_lock(hashtextextended('gwc:' || old_event.run_id, 0));
  SELECT projection_ordinal INTO STRICT original_ordinal
  FROM public.projection_events WHERE raw_event_id = old_event.id;
  FOR pass IN 1..2 LOOP
    SELECT jsonb_build_array(
      (SELECT to_jsonb(t) FROM public.runs t WHERE run_id = old_event.run_id),
      (SELECT jsonb_agg(t ORDER BY gate_id) FROM public.run_gates t WHERE run_id = old_event.run_id),
      (SELECT jsonb_agg(t ORDER BY node_id) FROM public.run_nodes t WHERE run_id = old_event.run_id),
      (SELECT jsonb_agg(t ORDER BY source_system) FROM public.observation_ingest_cursors t WHERE run_id = old_event.run_id),
      (SELECT jsonb_agg(t ORDER BY id) FROM public.observation_events_raw t WHERE run_id = old_event.run_id),
      (SELECT jsonb_agg(t ORDER BY projection_ordinal) FROM public.projection_events t WHERE run_id = old_event.run_id)
    ) INTO after_rows;
    IF pass = 1 THEN
      before_rows := after_rows;
      result := public.ingest_observation_event_v2(
        old_event.accepted_source_id, old_event.envelope, old_event.event_payload_digest);
      IF (result->>'idempotent_replay')::boolean IS DISTINCT FROM true
        OR result->>'status' IS DISTINCT FROM 'COMMITTED'
        OR (result->>'projection_ordinal')::bigint IS DISTINCT FROM original_ordinal
        OR (result->>'raw_event_id')::bigint IS DISTINCT FROM old_event.id THEN
        RAISE EXCEPTION 'Unexpected retry receipt';
      END IF;
    ELSIF before_rows IS DISTINCT FROM after_rows THEN
      RAISE EXCEPTION 'Retry changed durable history or read model';
    END IF;
  END LOOP;
END;
$test$;
ROLLBACK;
