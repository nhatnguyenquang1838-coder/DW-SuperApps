"""Import a verified GWC Q0 L3 receipt and serve it through DWO's local read API."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .qualification_http import create_read_only_qualification_server
from .qualification_models import (
    CheckStatus, DwoRunId, QualificationCheck, QualificationStatus,
    QualificationSubject, TaskRef, create_qualification_receipt,
)
from .qualification_projection import QualificationProjectionService
from .qualification_store import SQLiteQualificationReceiptStore

GRAPH_VERSION = "dwo.gwc-q0-l3/1"
ROW_FIELDS = (
    "run_id,source_system,source_sha,projection_ordinal,sequence,source_digest,"
    "lifecycle_profile,read_only_projection"
)


def read_object(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("qualification evidence must be a JSON object")
    return data


def subject_from_row(row: dict[str, Any], run_id: DwoRunId, repository: str) -> QualificationSubject:
    ordinal = row.get("projection_ordinal")
    digest = row.get("source_digest")
    profile = row.get("lifecycle_profile")
    if (
        row.get("run_id") != run_id.value
        or row.get("source_system") != "gwc"
        or row.get("read_only_projection") is not True
        or type(ordinal) is not int
        or ordinal < 1
        or not isinstance(digest, str)
        or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest)
        or not isinstance(profile, dict)
        or profile.get("id") != "gwc.universal-run.v2"
        or profile.get("version") != 2
    ):
        raise ValueError("invalid GWC projection subject")
    return QualificationSubject(
        dwo_run_id=run_id,
        task_ref=TaskRef("SCRUM-781"),
        source_repository=repository,
        source_sha=row["source_sha"],
        lifecycle_profile=profile["id"],
        projection_contract_version="dwo.projection-contract/2",
        reducer_version="dwo.reducer/1",
        durable_position=f"projection_ordinal={ordinal}@{digest}",
    )


@dataclass
class CurrentProjectionReader:
    endpoint: str
    publishable_key: str
    run_id: DwoRunId
    repository: str

    def read_row(self) -> dict[str, Any] | None:
        query = urlencode({
            "run_id": f"eq.{self.run_id.value}",
            "select": ROW_FIELDS,
            "order": "projection_ordinal.desc",
            "limit": 1,
        })
        request = Request(
            f"{self.endpoint.rstrip('/')}/rest/v1/projection_events?{query}",
            headers={"apikey": self.publishable_key, "Accept": "application/json"},
        )
        with urlopen(request, timeout=5) as response:
            rows = json.load(response)
        if not isinstance(rows, list) or len(rows) > 1 or any(not isinstance(row, dict) for row in rows):
            raise ValueError("unexpected projection query response")
        return rows[0] if rows else None

    def read_current_subject(self, run_id: DwoRunId) -> QualificationSubject | None:
        if run_id != self.run_id:
            return None
        row = self.read_row()
        return subject_from_row(row, run_id, self.repository) if row else None


def import_receipt(args: argparse.Namespace, reader: CurrentProjectionReader) -> str:
    # Use verifier code from the operator-selected, clean GWC candidate checkout.
    root = args.gwc_root.resolve(strict=True)
    sha = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
    if subprocess.check_output(["git", "-C", str(root), "status", "--porcelain", "-uno"], text=True).strip():
        raise ValueError("GWC verifier checkout has tracked changes")
    sys.path.insert(0, str(root))
    from tools.node_architect.observation_event import build_controller_decision_observation_event
    from tools.node_architect.q0_qualification import (
        MANDATORY_QUALIFICATION_ENTRIES, _digest, _validate_matrix, verify_q0_certification,
    )

    cert = read_object(args.bundle / "q0-certification-receipt.json")
    matrix_path = args.bundle / "qualification-matrix.json"
    matrix = read_object(matrix_path)
    decision = read_object(args.decision)
    if not verify_q0_certification(cert) or cert.get("certified_q0_sha") != sha:
        raise ValueError("Q0 L3 certification failed native verification")
    _validate_matrix(matrix)
    state = decision.get("successor_run_state", {})
    target = state.get("gate_evidence", {}).get("TARGET_VALIDATION_RECEIPT", {})
    if (
        cert.get("run_id") != reader.run_id.value
        or matrix.get("run_id") != reader.run_id.value
        or matrix.get("candidate_sha") != sha
        or matrix["digest"] != cert["qualification_matrix_digest"]
        or target.get("run_id") != reader.run_id.value
        or target.get("candidate_sha") != sha
        or target.get("dwo_sha") != args.dwo_sha
        or target.get("result") != "PASS"
        or target.get("gate") != "UR.G5"
        or target.get("qualification_matrix", {}).get("sha256") != hashlib.sha256(matrix_path.read_bytes()).hexdigest()
        or target.get("tested_state_digest") != state.get("predecessor_state_digest")
        or target.get("digest") != _digest({k: v for k, v in target.items() if k != "digest"})
        or target.get("runtime_plan_digest") != matrix.get("runtime_plan_digest")
        or state.get("runtime_plan_digest") != matrix.get("runtime_plan_digest")
        or state.get("active_gate") != "UR.G6"
        or decision.get("transition_receipt", {}).get("transition_ref") not in cert["forward_progress_refs"]
    ):
        raise ValueError("Q0 receipt, matrix, and target decision are not bound")
    event = build_controller_decision_observation_event(
        decision, source_repository=reader.repository, source_sha=sha,
        runtime_epoch=cert["runtime_epoch"], emitted_at=datetime.now(timezone.utc).isoformat(),
    )
    row = reader.read_row()
    if (
        not row or row.get("source_sha") != sha
        or row.get("source_digest") != event["source_digest"]
        or row.get("sequence") != event["sequence"]
    ):
        raise ValueError("verified Q0 position is not the current DWO projection")
    subject = subject_from_row(row, reader.run_id, reader.repository)
    source_ref = "gwc:l3:" + cert["receipt_digest"]
    checks = (
        QualificationCheck(name, CheckStatus.PASS, (source_ref, "gwc:matrix:" + matrix["digest"]))
        for name in MANDATORY_QUALIFICATION_ENTRIES
    )
    receipt = create_qualification_receipt(subject, GRAPH_VERSION, QualificationStatus.QUALIFIED, checks)
    with SQLiteQualificationReceiptStore(args.store) as writer:
        writer.put_idempotent(receipt)
    return receipt.receipt_id


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("import", "serve"))
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--repository", required=True, help="GWC source repository (owner/name)")
    parser.add_argument("--store", required=True, type=Path)
    parser.add_argument("--bundle", type=Path, help="Directory with the GWC L3 receipt and matrix")
    parser.add_argument("--decision", type=Path, help="GWC Controller decision that completed target validation")
    parser.add_argument("--gwc-root", type=Path, help="Trusted checkout of the certified GWC SHA")
    parser.add_argument("--dwo-sha", help="Exact DWO target SHA from the G5 receipt")
    parser.add_argument("--port", type=int, default=8123, help="Loopback GET port for serve mode")
    args = parser.parse_args()
    endpoint = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_READ_PUBLISHABLE_KEY")
    if not endpoint or not key:
        parser.error("SUPABASE_URL and SUPABASE_READ_PUBLISHABLE_KEY are required")
    reader = CurrentProjectionReader(endpoint, key, DwoRunId(args.run_id), args.repository)
    if args.mode == "import":
        if not args.bundle or not args.decision or not args.gwc_root or not args.dwo_sha:
            parser.error("import requires --bundle, --decision, --gwc-root and --dwo-sha")
        print(import_receipt(args, reader))
        return
    with SQLiteQualificationReceiptStore(args.store, read_only=True) as store:
        service = QualificationProjectionService(store, reader, graph_version=GRAPH_VERSION)
        with create_read_only_qualification_server(service, port=args.port) as server:
            print(f"DWO_QUALIFICATION_READ_URL=http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
