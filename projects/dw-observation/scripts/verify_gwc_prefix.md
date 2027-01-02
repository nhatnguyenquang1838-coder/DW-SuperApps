# Check GWC admission in a DWO preview

This check covers native genesis, the G0 and G1 controller decisions and the
three committed observations through entry to G2. It gives no result for
subsequent execution, Q0 completion, login scenarios or release readiness.

1. Use the GWC checkout at the Run's source SHA. Put that checkout and the
   DWO project on PYTHONPATH. Use the GWC environment and Python 3.10+.
2. Keep the original execution-plan.json, load-proof.json, genesis.json,
   controller-{2,3}.json, edge-{1,2,3}.json and the Run's executor receipt
   tree together in a private input directory.
3. Independently export all projection_events for this Run as a JSON array
   ordered by projection_ordinal. Include the fields read by verify().
   Use a new private output directory for each verification. From GWC run
   `python <dwo>/scripts/verify_gwc_prefix.py <input> <export.json> <output>`.
   Require exit code zero and receipt readback. Keep raw artifacts private.
4. Where the internal qualification reader is unavailable, supply the exact
   canonical receipt.json as server-only DWO_ADMISSION_RECEIPT. Only a trusted
   operator may supply evidence. Hashes check consistency, not authenticity.
   DWO_QUALIFICATION_READ_URL takes precedence, including on read failures.
5. For an independent functional run, set DWO_BUILD_SHA to the exact DWO
   commit. After the runner finishes, DWO_TEST_ATTEMPTS_JSON may contain an
   object with admissionDigest, observedOrdinal and sourceDigest from the
   checked snapshot plus rows in the existing REAL attempt format. Preserve
   evidence references and scope the case name to the actual checks.
   DWO_TEST_ATTEMPTS_PATH takes precedence. Neither input is a public variable.

Redeploy the preview after provisioning the evidence. A different Run, source
or build needs its own evidence. Replay keeps the chosen historical position
and does not display current attempts or qualification. LIVE describes a
subscribed current stream reconciled against a durable read.
