"""Verify archived native Q0 acceptance and bind it to a read-only DWO export.

Run from the clean GWC checkout with both GWC and DWO on PYTHONPATH.
The first phase returns events locally. It never sends data or grants effects.
Pass --rows only with an independent ordinal-ordered export from the observer.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess

from dw_observation.qualification_gwc_q0 import (
    CheckStatus, DwoRunId, QualificationCheck, QualificationProjectionService,
    QualificationStatus, SQLiteQualificationReceiptStore, create_qualification_receipt,
    import_receipt, read_object, subject_from_row,
)
from tools.node_architect.observation_event import (
    build_controller_decision_observation_event, build_observation_event,
)
from tools.node_architect.q0_qualification import can_start_login_r00
from tools.node_architect.universal_run_controller import _digest

GRAPH = "dwo.gwc-q0-l3-accepted/1"
REPO = "nhatnguyenquang1838-coder/gwc"
FIELDS = ("run_id", "source_system", "source_sha", "sequence", "projection_ordinal",
          "gate", "runtime_state", "node_id", "source_digest", "source_event_id",
          "typed_next", "runtime_epoch", "raw_event_id")


def require(valid, message):
    if not valid:
        raise ValueError(message)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def sha(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def events_from_archive(native, bundle, accepted):
    cert = read_object(bundle / "q0-certification-receipt.json")
    package = read_object(accepted / "q0-accepted-handoff.json")
    require(can_start_login_r00(certification=cert, acceptance=package), "invalid handoff")
    genesis = read_object(native / "genesis.json")
    state = genesis["run_state"]
    require(state["sequence"] == 1 and state["run_id"] == cert["run_id"]
            and state["state_digest"] == _digest(state, "state_digest"), "invalid genesis")
    binding = dict(source_repository=REPO, source_sha=cert["certified_q0_sha"],
                   runtime_epoch=cert["runtime_epoch"], node_id="q0.qualification-campaign")
    events = [build_observation_event(state, **binding)]
    final = read_object(accepted / "accepted-observation-event.json")
    for n in range(2, 9):
        folder = native if n < 7 else bundle if n == 7 else accepted
        decision = read_object(folder / f"decision-{n}.json")
        successor = decision["successor_run_state"]
        require(successor["sequence"] == n and successor["run_id"] == cert["run_id"]
                and successor["predecessor_state_digest"] == state["state_digest"]
                and successor["state_digest"] == _digest(successor, "state_digest")
                and successor["authority_granted"] is False and successor["executed_effects"] == [],
                f"invalid successor at {n}")
        events.append(build_controller_decision_observation_event(
            decision, emitted_at=(final["occurred_at"] if n == 8 else datetime.now(timezone.utc).isoformat()),
            **binding))
        state = successor
    require(state["gate_evidence"] == {
        "Q0_ACCEPTANCE_RECEIPT": package["acceptance"], "CLOSURE_RECEIPT": package["closure"],
        "HANDOFF_RECEIPT": package["handoff"]} and state["terminal_state"] == "ACCEPTED"
        and state["typed_next"] == "TERMINAL" and events[-1] == final, "acceptance mismatch")
    return events


class Position:
    repository = REPO

    def __init__(self, row):
        self.row = row
        self.run_id = DwoRunId(row["run_id"])

    def read_row(self):
        return self.row

    def read_current_subject(self, run_id):
        require(run_id == self.run_id, "wrong Run")
        return subject_from_row(self.row, run_id, REPO)


def verify_history(events, rows):
    require(len(events) == len(rows) == 8, "expected eight native records")
    previous = 0
    for evt, row in zip(events, rows, strict=True):
        runtime = evt["runtime"]
        require(type(row["projection_ordinal"]) is int and row["projection_ordinal"] > previous
                and type(row["sequence"]) is int and row["raw_event_id"] is not None
                and row["read_only_projection"] is True
                and row["source_system"] == "gwc" and row["source_sha"] == evt["source"]["sha"]
                and row["source_event_id"] == evt["event_id"] and row["run_id"] == evt["run_id"]
                and row["sequence"] == evt["sequence"] and row["source_digest"] == evt["source_digest"]
                and row["lifecycle_profile"] == runtime["profile"] and row["runtime_epoch"] == runtime["epoch"]
                and row["gate"] == runtime["gate"] and row["runtime_state"] == runtime["state"]
                and row["node_id"] == runtime["node_id"] and row["typed_next"] == runtime["typed_next"],
                "projection mismatch")
        previous = row["projection_ordinal"]
    return "sha256:" + sha([[row[k] for k in FIELDS] for row in rows])


def export(args, events):
    rows = json.loads(args.rows.read_text(encoding="utf-8-sig"))
    history = verify_history(events, rows)
    args.gwc_root = Path.cwd()
    args.decision = args.bundle / "decision-7.json"
    args.store = args.output / "verified.sqlite"
    import_receipt(args, Position(rows[6]))
    final = Position(rows[7])
    cert = read_object(args.bundle / "q0-certification-receipt.json")
    acceptance = read_object(args.accepted / "q0-accepted-handoff.json")["acceptance"]
    refs = {"l3": cert["receipt_digest"], "matrix": cert["qualification_matrix_digest"],
            "acceptance": acceptance["receipt_digest"], "history": history}
    checks = [QualificationCheck(k, CheckStatus.PASS, ("gwc:" + k + ":" + v,)) for k, v in refs.items()]
    receipt = create_qualification_receipt(final.read_current_subject(final.run_id), GRAPH,
                                           QualificationStatus.QUALIFIED, checks)
    with SQLiteQualificationReceiptStore(args.store) as db:
        db.put_idempotent(receipt)
    with SQLiteQualificationReceiptStore(args.store, read_only=True) as db:
        projection = QualificationProjectionService(db, final, graph_version=GRAPH).read(final.run_id)
    require(projection["status"] == "QUALIFIED" and projection["receipt_id"] == receipt.receipt_id,
            "receipt readback mismatch")
    payload = {"build": args.build, "projection": projection}
    (args.output / "q0.json").write_text(canonical({"payload": payload, "checksum": sha(payload)}),
                                         encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("native", "bundle", "accepted", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--rows", type=Path)
    parser.add_argument("--build", required=True, help="DWO observer build SHA")
    parser.add_argument("--dwo-sha", required=True, help="DWO SHA originally certified in sandbox")
    args = parser.parse_args()
    events = events_from_archive(args.native, args.bundle, args.accepted)
    require(subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
            == events[0]["source"]["sha"], "GWC SHA mismatch")
    if args.rows:
        export(args, events)
    else:
        (args.output / "q0-events.json").write_text(canonical(events), encoding="utf-8")
