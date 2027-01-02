"""Offline V1 observation qualification. Run from the pinned GWC checkout.

Use trusted native artifacts and an independently exported, ordinal-ordered
projection_events prefix. No effects, network, or stage beyond admission to G2.
PYTHONPATH needs both GWC and the DWO project. Never publish the raw inputs.
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from tools.node_architect.q0_native_bootstrap import build_native_q0_bootstrap
from tools.node_architect.q0_native_g1_admission import build_native_g1_plan_receipt
from tools.node_architect.universal_run_controller import UniversalController
from tools.node_architect.universal_run_persistence import make_checkpoint_document

from dw_observation.qualification_models import (
    CheckStatus, DwoRunId, QualificationCheck, QualificationStatus,
    QualificationSubject, create_qualification_receipt,
)
from dw_observation.qualification_store import SQLiteQualificationReceiptStore


GRAPH = "dwo.gwc-admission-g0-g2/1"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def digest(value):
    data = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return "sha256:" + hashlib.sha256(data.encode()).hexdigest()


def git(*args):
    return subprocess.check_output(["git", *args], encoding="utf-8").strip()


def verify(root, rows):
    require(len(rows) == 3, "exact genesis and two transitions required")
    genesis = read(root / "genesis.json")
    plan = genesis["runtime_plan"]
    binding = plan["source_binding"]
    repo = binding["repository"]
    sha = binding["pre_head_sha"]
    run = plan["run_id"]
    require(repo == "nhatnguyenquang1838-coder/gwc" and sha == git("rev-parse", "HEAD")
            and not git("status", "--porcelain", "--", "tools", "core"), "source mismatch")
    require(Path(run).name == run and run.startswith("scrum781-q0-"), "invalid run")
    contract = read(root / "execution-plan.json")
    expected = json.loads(git("show", "HEAD:core/node-architect/scrum781-q0-controlled-failure-execution-plan-r3.json"))
    expected.update(run_id=run, branch=binding["branch"], current_gate="UR.G0")
    require(contract == expected, "execution contract drift")
    info = genesis["run_state"]["bootstrap_provenance"]
    dag = {"nodes": [{"id": f"W{i}", "predecessors": [] if i == 1 else [f"W{i-1}"]}
                     for i in range(1, 7)]}
    manifest = build_native_q0_bootstrap(
        execution_plan=contract, execution_plan_ref=info["execution_plan_ref"],
        candidate_sha=sha, base_sha=binding["base_sha"], dag=dag,
        created_at=info["created_at"], created_by=info["created_by"])
    controller = UniversalController.from_manifest(profile=manifest["profile"], manifest=manifest)
    checkpoint = make_checkpoint_document(run_state=controller.run_state,
        runtime_plan=controller.runtime_plan, node_allocation=controller.node_allocation)
    require(checkpoint == genesis, "native genesis mismatch")
    proof = read(root / "load-proof.json")
    require(proof["loaded_source_sha"] == proof["head_sha"] == proof["candidate_sha"] == sha
            and proof["loaded_profile_digest"] == plan["qualification_profile_digest"],
            "historical load metadata mismatch")
    receipts = list((root / run).glob("*/executor-action-receipt.json"))
    require(len(receipts) == 1, "ambiguous G0 receipt")
    actor = read(receipts[0])
    # Replay pure controller decisions. Suppress the downstream observer entirely.
    with patch.object(UniversalController, "_observe_committed_transition", return_value=None):
        controller.assign_current_action()
        g0 = controller.consume_executor_receipt(actor, evidence_artifacts={
            "UNDERSTANDING_RECEIPT": {"ref": proof["load_proof_ref"]}})
        controller.assign_current_action()
        admission = build_native_g1_plan_receipt(
            run_id=run, runtime_plan_digest=plan["digest"], candidate_sha=sha, source_head=sha,
            runtime_plan=plan, node_allocation=manifest["node_allocation"],
            provenance_ref=info["execution_plan_ref"], decision_ref="V1-observation-scope")
        g1 = controller.complete_controller_owned_gate(evidence={"PLAN_RECEIPT": admission})
    for i, decision in enumerate((g0, g1), 2):
        require(decision == read(root / f"controller-{i}.json"), f"decision mismatch {i}")
        require(decision["authority_granted"] is False and decision["executed_effects"] == []
                and decision["gate_advanced"] is True, "invalid authority or transition")
    states = [genesis["run_state"], g0["successor_run_state"], g1["successor_run_state"]]
    refs = [f"{run}:native-genesis", g0["transition_receipt"]["transition_ref"],
            g1["transition_receipt"]["transition_ref"]]
    prev = 0
    history = []
    for i, (row, state, ref) in enumerate(zip(rows, states, refs, strict=True), 1):
        ack = read(root / f"edge-{i}.json")
        require(row["projection_ordinal"] > prev and row["sequence"] == state["sequence"] == i,
                "ordering mismatch")
        prev = row["projection_ordinal"]
        require(row["run_id"] == run and row["source_system"] == "gwc"
                and row["source_sha"] == sha and row["source_digest"] == state["state_digest"]
                and row["runtime_epoch"] == state["runtime_epoch"]
                and row["lifecycle_profile"] == {"id": "gwc.universal-run.v2", "version": 2}
                and row["gate"] == state["active_gate"] == f"UR.G{i-1}"
                and row["runtime_state"] == "ACTIVE" and row["typed_next"] == state["typed_next"]
                and row["node_id"] == "q0.qualification-campaign"
                and row["read_only_projection"] is True and state["authority_granted"] is False
                and state["executed_effects"] == [], "native projection mismatch")
        require(ack["event_id"] == row["source_event_id"] == ref and ack["status"] == "COMMITTED"
                and ack["projection_ordinal"] == prev and ack["raw_event_id"] == row["raw_event_id"]
                and ack["broadcast_status"] == "OK", "edge acknowledgement mismatch")
        history.append([row[k] for k in ("run_id", "source_system", "source_sha", "sequence",
            "projection_ordinal", "gate", "runtime_state", "node_id", "source_digest",
            "source_event_id", "typed_next", "runtime_epoch", "raw_event_id")])
    subject = QualificationSubject(DwoRunId(run), None, repo, sha, "gwc.universal-run.v2",
        "gwc.observation-event/v2", "native-controller-replay/1",
        f"projection_ordinal={prev}@{states[-1]['state_digest']}")
    proofs = {"native-genesis": genesis, "controller-replay": [g0, g1],
              "admission-plan": admission, "projection-history": history}
    checks = [QualificationCheck(key, CheckStatus.PASS, (key + ":" + digest(value),))
              for key, value in proofs.items()]
    return create_qualification_receipt(subject, GRAPH, QualificationStatus.QUALIFIED, checks)


if __name__ == "__main__":
    source, export, output = map(Path, sys.argv[1:])
    receipt = verify(source, read(export))
    db = output / "admission.sqlite"
    with SQLiteQualificationReceiptStore(db) as store:
        store.put_idempotent(receipt)
    with SQLiteQualificationReceiptStore(db, read_only=True) as store:
        require(store.get(receipt.qualification_id) == receipt, "receipt readback mismatch")
    (output / "receipt.json").write_text(json.dumps(receipt.to_dict(), sort_keys=True,
        separators=(",", ":")), encoding="utf-8")
    print(receipt.receipt_id)
