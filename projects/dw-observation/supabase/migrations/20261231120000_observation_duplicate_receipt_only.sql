-- Preserve source binding, locking and first delivery from 20261103161000.
-- A missing or ambiguous projection requires a separate, explicit reconciliation.
CREATE OR REPLACE FUNCTION public.ingest_observation_event_v2(
  p_source_id text,
  p_event jsonb,
  p_event_payload_digest text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_source_system text;
  v_source_event_id text;
  v_run_id text;
  v_sequence bigint;
  v_existing public.observation_events_raw%ROWTYPE;
  v_cursor public.observation_ingest_cursors%ROWTYPE;
  v_raw_id bigint;
  v_projection_ordinal bigint;
  v_source_sha text;
  v_source_repository text;
  v_source_schema text;
  v_occurred_at timestamptz;
BEGIN
  IF p_event IS NULL
     OR p_event->>'schema_id' <> 'gwc.observation-event/v2'
     OR p_event->>'schema_version' <> '2'
     OR p_event #>> '{source,system}' <> 'gwc' THEN
    RAISE EXCEPTION 'SCHEMA_UNSUPPORTED' USING ERRCODE='P0001';
  END IF;

  IF p_source_id IS NULL OR btrim(p_source_id) = ''
     OR p_event->>'event_id' IS NULL
     OR p_event->>'run_id' IS NULL
     OR p_event->>'sequence' !~ '^[0-9]+$'
     OR p_event #>> '{source,sha}' !~ '^[0-9a-f]{40}$'
     OR p_event->>'source_digest' !~ '^sha256:[0-9a-f]{64}$'
     OR p_event_payload_digest !~ '^sha256:[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'OBSERVATION_EVENT_INVALID' USING ERRCODE='P0001';
  END IF;

  v_source_system := p_event #>> '{source,system}';
  v_source_event_id := p_event->>'event_id';
  v_run_id := p_event->>'run_id';
  v_sequence := (p_event->>'sequence')::bigint;
  v_source_sha := p_event #>> '{source,sha}';
  v_source_repository := p_event #>> '{source,repository}';
  v_source_schema := p_event->>'schema_id';

  BEGIN
    v_occurred_at := (p_event->>'occurred_at')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'OBSERVATION_EVENT_INVALID' USING ERRCODE='P0001';
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM public.observation_source_bindings b
    WHERE b.enabled
      AND b.source_id = p_source_id
      AND b.source_system = v_source_system
      AND b.source_repository = v_source_repository
      AND b.source_schema = v_source_schema
      AND (
        (b.sha_policy = 'EXACT' AND b.source_sha = v_source_sha)
        OR (b.sha_policy = 'ANY_SIGNED' AND b.source_sha IS NULL)
      )
  ) THEN
    RAISE EXCEPTION 'SOURCE_BINDING_MISMATCH' USING ERRCODE='P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_source_system || ':' || v_run_id, 0)
  );

  SELECT *
    INTO v_existing
  FROM public.observation_events_raw
  WHERE source_system = v_source_system
    AND source_event_id = v_source_event_id;

  IF FOUND THEN
    IF v_existing.event_payload_digest <> p_event_payload_digest THEN
      RAISE EXCEPTION 'EVENT_ID_DIGEST_CONFLICT' USING ERRCODE='P0001';
    END IF;
    IF v_existing.accepted_source_id IS NOT NULL
       AND v_existing.accepted_source_id <> p_source_id THEN
      RAISE EXCEPTION 'EVENT_SOURCE_ID_CONFLICT' USING ERRCODE='P0001';
    END IF;

    -- Retries are receipt lookups. Do not regress E2 when E1 arrives again.
    IF v_existing.run_id IS DISTINCT FROM v_run_id
       OR v_existing.source_sequence IS DISTINCT FROM v_sequence
       OR v_existing.envelope IS DISTINCT FROM p_event THEN
      RAISE EXCEPTION 'EVENT_ID_DIGEST_CONFLICT' USING ERRCODE='P0001';
    END IF;

    SELECT p.projection_ordinal INTO STRICT v_projection_ordinal
    FROM public.projection_events p
    WHERE p.run_id = v_run_id AND p.source_system = v_source_system
      AND p.source_event_id = v_source_event_id AND p.raw_event_id = v_existing.id
      AND v_existing.projection_status = 'COMMITTED';

    RETURN jsonb_build_object(
      'status','COMMITTED',
      'raw_event_id',v_existing.id,
      'projection_ordinal',v_projection_ordinal,
      'event_id',v_source_event_id,
      'payload_digest',p_event_payload_digest,
      'idempotent_replay',true
    );
  END IF;

  SELECT *
    INTO v_cursor
  FROM public.observation_ingest_cursors
  WHERE source_system = v_source_system
    AND run_id = v_run_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_cursor.gap_state <> 'NONE'
       OR v_sequence <> v_cursor.last_sequence + 1 THEN
      RAISE EXCEPTION 'SOURCE_SEQUENCE_GAP' USING ERRCODE='P0001';
    END IF;
  END IF;

  INSERT INTO public.observation_events_raw (
    source_system, source_schema, source_event_id, run_id, source_sequence,
    event_type, occurred_at, source_repository, source_sha, runtime_epoch,
    lifecycle_profile, gate, runtime_state, node_id, typed_next, outcome, actor,
    authority_ref, evidence_refs, source_digest, event_payload_digest, envelope,
    accepted_source_id
  ) VALUES (
    v_source_system, v_source_schema, v_source_event_id, v_run_id, v_sequence,
    p_event->>'event_type', v_occurred_at, v_source_repository, v_source_sha,
    p_event #>> '{runtime,epoch}', p_event #> '{runtime,profile}',
    p_event #>> '{runtime,gate}', p_event #>> '{runtime,state}',
    p_event #>> '{runtime,node_id}', p_event #>> '{runtime,typed_next}',
    p_event->>'outcome', p_event->'actor', p_event->>'authority_ref',
    COALESCE(p_event->'evidence_refs','[]'::jsonb),
    p_event->>'source_digest', p_event_payload_digest, p_event, p_source_id
  )
  RETURNING id INTO v_raw_id;

  PERFORM public._materialize_gwc_observation_read_model_v2(p_event, p_source_id);

  INSERT INTO public.projection_events (
    run_id, source_system, source_event_id, sequence, event_type, occurred_at,
    gate, node_id, actor, outcome, before, after, evidence_refs, authority_ref,
    source_digest, read_only_projection, raw_event_id, runtime_epoch,
    lifecycle_profile, runtime_state, typed_next, source_sha
  ) VALUES (
    v_run_id, v_source_system, v_source_event_id, v_sequence,
    p_event->>'event_type', v_occurred_at,
    p_event #>> '{runtime,gate}', p_event #>> '{runtime,node_id}',
    p_event->'actor', p_event->>'outcome', NULL, NULL,
    COALESCE(p_event->'evidence_refs','[]'::jsonb),
    p_event->>'authority_ref', p_event->>'source_digest', TRUE,
    v_raw_id, p_event #>> '{runtime,epoch}', p_event #> '{runtime,profile}',
    p_event #>> '{runtime,state}', p_event #>> '{runtime,typed_next}', v_source_sha
  )
  RETURNING projection_ordinal INTO v_projection_ordinal;

  INSERT INTO public.observation_ingest_cursors (
    source_system, run_id, last_sequence, last_event_id,
    last_source_digest, last_event_payload_digest, gap_state
  ) VALUES (
    v_source_system, v_run_id, v_sequence, v_source_event_id,
    p_event->>'source_digest', p_event_payload_digest, 'NONE'
  )
  ON CONFLICT (source_system, run_id) DO UPDATE SET
    last_sequence = EXCLUDED.last_sequence,
    last_event_id = EXCLUDED.last_event_id,
    last_source_digest = EXCLUDED.last_source_digest,
    last_event_payload_digest = EXCLUDED.last_event_payload_digest,
    gap_state = 'NONE',
    updated_at = now();

  UPDATE public.observation_events_raw
  SET projection_status = 'COMMITTED'
  WHERE id = v_raw_id;

  RETURN jsonb_build_object(
    'status','COMMITTED',
    'raw_event_id',v_raw_id,
    'projection_ordinal',v_projection_ordinal,
    'event_id',v_source_event_id,
    'payload_digest',p_event_payload_digest,
    'idempotent_replay',false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_observation_event_v2(text,jsonb,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_observation_event_v2(text,jsonb,text)
  TO service_role;
