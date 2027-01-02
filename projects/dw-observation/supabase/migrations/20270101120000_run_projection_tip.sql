CREATE VIEW public.dwo_run_projection_tip_v1
WITH (security_invoker = true) AS
SELECT DISTINCT ON (run_id) run_id, projection_ordinal, sequence
FROM public.projection_events
ORDER BY run_id, projection_ordinal DESC;

REVOKE ALL ON public.dwo_run_projection_tip_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dwo_run_projection_tip_v1 TO anon, authenticated;
