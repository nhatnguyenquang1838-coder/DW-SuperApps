# dw-observation

DW Run Observatory — a **read-only, deterministic projection** of DW-SuperApps /
GWC execution state. Source-of-truth binding only; this app never mutates
governance, never parses Slack, and never writes to GWC.

## Scope (M0 / SCRUM-555 / node #71)

- `RunProjectionEvent` v1 — the canonical event record projected by the app.
- Read-only adapters: `TaskControllerAdapter`, `GwcAdapter` (pull only).
- `projector.reduce(events)` — **deterministic reducer** (stable ordering, no
  wall-clock/random dependence beyond explicit event timestamps).
- Golden fixtures + replay tests (reproducible, no network).

## Non-goals (excluded by contract)

- No Slack parsing.
- No governance mutation (no G0..G6, no approval writes, no Jira writes).
- No GWC repo mutation. GWC is bound as **app-owned read-only metadata** to
  `nhatnguyenquang1838-coder/gwc@pre-prod@10deaa4d…` (DurableEvent schema). The
  root `projects/gwc` Power integration pin and `.gitmodules` are owned by the
  Power manifest / compatibility lock and are out of this app's scope.
- No deploy / release / production config / secrets.

## Layout

```
dw_observation/
  events.py        # RunProjectionEvent v1 model + validation
  adapters.py      # TaskControllerAdapter, GwcAdapter (read-only)
  reducer.py       # deterministic reduce(events) -> Projection
  projection.py    # Projection dataclasses
  fixtures.py      # golden fixture loader (local JSON only)
tests/
  test_events.py
  test_reducer.py
  test_adapters.py
  test_fixtures.py
fixtures/
  run_scrum555_m0.json     # golden event stream
  projection_scrum555_m0.json  # golden expected projection
```


## Read GWC Q0 qualification

The GWC Q0 bridge imports a verified L3 receipt into the DWO SQLite receipt
store and serves qualification on loopback. Run both commands from this
project with `SUPABASE_URL` and `SUPABASE_READ_PUBLISHABLE_KEY` set to the DWO
read source. The import requires a clean checkout of the certified GWC commit
with its Python dependencies available.

```sh
python -m dw_observation.qualification_gwc_q0 import \
  --store /path/to/qualification.sqlite --run-id RUN_ID --repository OWNER/GWC \
  --bundle /path/to/q0-evidence --decision /path/to/g5-controller-decision.json \
  --gwc-root /path/to/gwc --dwo-sha EXACT_DWO_TARGET_SHA

python -m dw_observation.qualification_gwc_q0 serve \
  --store /path/to/qualification.sqlite --run-id RUN_ID --repository OWNER/GWC
```

Set `DWO_QUALIFICATION_READ_URL` on the DWO server to the loopback URL printed
by the bridge. The import matches the current projection against the verified
decision. The read service returns `DRIFTED` if the stored receipt and current
Run subject diverge.

## Verify a hosted replay of an accepted Q0 sandbox Run

Use scripts/export_accepted_q0.py from a clean GWC checkout with GWC and
DWO on PYTHONPATH. Pass --native for the genesis and decisions 2–6,
--bundle for the certification matrix and decision 7, --accepted for the
sealed handoff and decision 8, and --output for an existing private folder.
Use --dwo-sha for the exact original sandbox target and --build for the
observer deployment SHA. These identify different roles.

Without --rows the tool prepares events locally. Reconstructed intermediate
events carry their new emission times. The final observation must match the
original accepted event. Publication is a separate authorized operation.
Supply --rows with the complete independent projection_events JSON array
ordered by projection_ordinal for the observed Run. Require successful exit
and readback before setting DWO_Q0_PROJECTION to the canonical q0.json on
the server. The export is trusted operator input. Its checksum only detects
corruption. DWO_BUILD_SHA must match the observer commit. A configured
qualification read service takes precedence. No raw checkpoints are needed
on the web server.

The display verifies an accepted sandbox campaign against its observed
history. It does not certify the observer build, grant effect authority or
authorize release. DWO_TEST_ATTEMPTS_JSON accepts a bundle or an array of
bundles with exactly one matching history digest. Each result still needs
its exact Run and build pair.
