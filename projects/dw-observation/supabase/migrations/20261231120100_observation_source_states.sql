-- A later gate is not evidence for every prior node. Do not backfill history.
CREATE OR REPLACE FUNCTION public._materialize_gwc_observation_read_model_v2(
  p_event jsonb,
  p_accepted_source_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_run_id text := p_event->>'run_id';
  v_event_id text := p_event->>'event_id';
  v_sequence bigint := (p_event->>'sequence')::bigint;
  v_occurred_at timestamptz := (p_event->>'occurred_at')::timestamptz;
  v_source_sha text := p_event #>> '{source,sha}';
  v_source_schema text := p_event->>'schema_id';
  v_gate text := p_event #>> '{runtime,gate}';
  v_runtime_state text := p_event #>> '{runtime,state}';
  v_node_source text := p_event #>> '{runtime,node_id}';

  v_gate_id text;
  v_node_id text;
  v_source_refs text[];
BEGIN
  IF v_run_id IS NULL OR v_event_id IS NULL THEN
    RAISE EXCEPTION 'OBSERVATION_READ_MODEL_IDENTITY_MISSING' USING ERRCODE='P0001';
  END IF;

  v_gate_id := CASE
    WHEN v_gate IS NULL OR btrim(v_gate) = '' THEN NULL
    ELSE v_run_id || '::' || v_gate
  END;

  v_node_id := CASE
    WHEN v_node_source IS NULL OR btrim(v_node_source) = '' THEN NULL
    ELSE v_run_id || '::node::' || v_node_source
  END;

  v_source_refs := ARRAY(
    SELECT DISTINCT x
    FROM unnest(
      ARRAY[v_event_id] ||
      ARRAY(
        SELECT jsonb_array_elements_text(
          CASE
            WHEN jsonb_typeof(COALESCE(p_event->'evidence_refs','[]'::jsonb)) = 'array'
              THEN COALESCE(p_event->'evidence_refs','[]'::jsonb)
            ELSE '[]'::jsonb
          END
        )
      )
    ) AS x
    WHERE x IS NOT NULL AND btrim(x) <> ''
  );

  INSERT INTO public.runs (
    run_id, run_kind, source_system, head_sha, authority_ref,
    started_at, completed_at, source_refs, payload
  ) VALUES (
    v_run_id, 'observed_real', 'gwc', v_source_sha, p_event->>'authority_ref',
    v_occurred_at,
    CASE WHEN v_gate = 'UR.G6' AND v_runtime_state = 'PASSED' THEN v_occurred_at ELSE NULL END,
    v_source_refs,
    jsonb_build_object(
      'runtime_epoch', p_event #>> '{runtime,epoch}',
      'lifecycle_profile', p_event #> '{runtime,profile}',
      'observation_contract', v_source_schema,
      'accepted_source_id', p_accepted_source_id,
      'last_source_sequence', v_sequence,
      'last_gate', v_gate,
      'last_runtime_state', v_runtime_state,
      'last_node_id', v_node_source,
      'last_typed_next', p_event #>> '{runtime,typed_next}'
    )
  )
  ON CONFLICT (run_id) DO UPDATE SET
    head_sha = EXCLUDED.head_sha,
    authority_ref = COALESCE(EXCLUDED.authority_ref, runs.authority_ref),
    started_at = LEAST(COALESCE(runs.started_at, EXCLUDED.started_at), EXCLUDED.started_at),
    completed_at = COALESCE(EXCLUDED.completed_at, runs.completed_at),
    source_refs = ARRAY(
      SELECT DISTINCT x
      FROM unnest(COALESCE(runs.source_refs,'{}'::text[]) || EXCLUDED.source_refs) AS x
      WHERE x IS NOT NULL AND btrim(x) <> ''
    ),
    payload = runs.payload || EXCLUDED.payload;

  IF v_gate_id IS NOT NULL THEN
    -- Only the observed gate and the explicitly named node can change.
    INSERT INTO public.run_gates (
      gate_id, run_id, gate_label, boundary, authority_ref, state, summary,
      node_count, artifact_count, source_refs
    ) VALUES (
      v_gate_id, v_run_id, v_gate, 'GWC_UNIVERSAL_V2',
      p_event->>'authority_ref',
      COALESCE(NULLIF(v_runtime_state,''), NULLIF(p_event->>'outcome',''), 'UNKNOWN'),
      COALESCE(p_event->>'event_type','RUN_STATE_CHANGED') || ' / ' ||
        COALESCE(NULLIF(p_event->>'outcome',''),'UNKNOWN'),
      0,
      CASE
        WHEN jsonb_typeof(COALESCE(p_event->'evidence_refs','[]'::jsonb)) = 'array'
          THEN jsonb_array_length(COALESCE(p_event->'evidence_refs','[]'::jsonb))
        ELSE 0
      END,
      v_source_refs
    )
    ON CONFLICT (gate_id) DO UPDATE SET
      state = EXCLUDED.state,
      authority_ref = COALESCE(EXCLUDED.authority_ref, run_gates.authority_ref),
      summary = EXCLUDED.summary,
      artifact_count = GREATEST(COALESCE(run_gates.artifact_count,0), COALESCE(EXCLUDED.artifact_count,0)),
      source_refs = ARRAY(
        SELECT DISTINCT x
        FROM unnest(COALESCE(run_gates.source_refs,'{}'::text[]) || EXCLUDED.source_refs) AS x
        WHERE x IS NOT NULL AND btrim(x) <> ''
      );

    IF v_node_id IS NOT NULL THEN
      INSERT INTO public.run_nodes (
        node_id, run_id, gate_id, family, boundary, state, label, source_refs
      ) VALUES (
        v_node_id, v_run_id, v_gate_id,
        'GWC_UNIVERSAL_V2', 'OBSERVED_RUNTIME',
        COALESCE(NULLIF(v_runtime_state,''), NULLIF(p_event->>'outcome',''), 'UNKNOWN'),
        v_node_source, v_source_refs
      )
      ON CONFLICT (node_id) DO UPDATE SET
        gate_id = EXCLUDED.gate_id,
        state = EXCLUDED.state,
        label = EXCLUDED.label,
        source_refs = ARRAY(
          SELECT DISTINCT x
          FROM unnest(COALESCE(run_nodes.source_refs,'{}'::text[]) || EXCLUDED.source_refs) AS x
          WHERE x IS NOT NULL AND btrim(x) <> ''
        );
    END IF;

    UPDATE public.run_gates g
    SET node_count = (
      SELECT count(*)::int
      FROM public.run_nodes n
      WHERE n.run_id = v_run_id
        AND n.gate_id = v_gate_id
    )
    WHERE g.gate_id = v_gate_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._materialize_gwc_observation_read_model_v2(jsonb,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._materialize_gwc_observation_read_model_v2(jsonb,text)
  TO service_role;
