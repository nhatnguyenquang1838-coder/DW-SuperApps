"""Exercise the actual PL/pgSQL through a disposable, socket-only local database.

Run with python -m pytest tests/test_native_retry_postgres.py as a non-root
user with PostgreSQL server tools installed. Never consumes a DSN or PG* config.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

import pytest

APP = Path(__file__).resolve().parents[1]
MIGRATIONS = APP / "supabase" / "migrations"


def _binaries():
    init = shutil.which("initdb")
    options = ([Path(init).parent] if init else []) + sorted(
        Path("/usr/lib/postgresql").glob("*/bin"), reverse=True
    )
    for folder in options:
        if all((folder / name).is_file() for name in ("initdb", "pg_ctl", "psql")):
            return folder
    pytest.skip("PostgreSQL server tools required for the isolated SQL regression")


def _send(seq, gate, state, node):
    event = {
        "schema_id": "gwc.observation-event/v2", "schema_version": 2,
        "run_id": "retry-test", "event_id": f"evt-{seq}", "sequence": seq,
        "source": {"system": "gwc", "sha": "a" * 40, "repository": "test/gwc"},
        "event_type": "RUN_STATE_CHANGED", "occurred_at": f"2026-12-31T00:00:0{seq}Z",
        "runtime": {"gate": gate, "state": state, "node_id": node, "typed_next": f"next-{seq}"},
        "source_digest": "sha256:" + str(seq) * 64, "evidence_refs": [f"proof-{seq}"],
    }
    # Synthetic SQL inputs only. No network, signing, or Edge receipt involved.
    return (
        "SELECT public.ingest_observation_event_v2('test-source',"
        f"$evt${json.dumps(event)}$evt$::jsonb, 'sha256:{str(seq) * 64}');"
    )


def test_native_duplicate_preserves_projection_and_source_states():
    if os.name != "posix" or os.geteuid() == 0:
        pytest.skip("initdb requires an unprivileged POSIX account")
    tools = _binaries()
    with TemporaryDirectory(prefix="dwo-pg-") as temp:
        data = Path(temp) / "data"
        env = {"LC_ALL": "C", "PATH": os.defpath, "HOME": temp}
        ctl = [tools / "pg_ctl", "-D", data, "-w"]
        subprocess.run([tools / "initdb", "-D", data, "--username=postgres", "-E", "UTF8",
                        "--auth-local=trust", "--auth-host=reject"], env=env, check=True)
        subprocess.run(ctl + ["-l", Path(temp) / "pg.log", "-o",
                               f"-c listen_addresses='' -k {temp}", "start"], env=env, check=True)
        try:
            def sql(statement, expected_error=None):
                result = subprocess.run(
                    [tools / "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
                     "-h", temp, "-U", "postgres", "-d", "postgres"],
                    env=env, input=statement, text=True, capture_output=True, timeout=25,
                )
                if expected_error:
                    assert result.returncode and expected_error in result.stderr, result.stderr
                else:
                    assert result.returncode == 0, result.stderr
                return result.stdout.strip()

            sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;")
            for prefix in ("20260823080000", "20260823100000", "20261103"):
                files = sorted(MIGRATIONS.glob(prefix + "*.sql"))
                assert files
                for file in files:
                    sql(file.read_text(encoding="utf-8"))
            sql("""INSERT INTO observation_source_bindings
                (source_id, source_system, source_repository, source_sha, source_schema)
                VALUES ('test-source','gwc','test/gwc',repeat('a',40),'gwc.observation-event/v2');""")
            sql("SET ROLE service_role;" + _send(1, "UR.G1", "ACTIVE", "N") +
                _send(2, "UR.G1", "WAITING", "N"))
            retry = (APP / "scripts/verify-native-retry-no-regression.sql").read_text(encoding="utf-8")
            sql(retry, expected_error="Retry changed durable history or read model")
            for prefix in ("20261231120000", "20261231120100"):
                sql(next(MIGRATIONS.glob(prefix + "*.sql")).read_text(encoding="utf-8"))
            sql(retry)
            sql("SET ROLE service_role;" + _send(3, "UR.G2", "BLOCKED", "M") +
                _send(4, "UR.G6", "ACTIVE", "Z"))
            sql(retry)
            assert sql("SELECT state FROM run_nodes WHERE node_id='retry-test::node::N'") == "WAITING"
            assert sql("SELECT state FROM run_gates WHERE gate_id='retry-test::UR.G2'") == "BLOCKED"
            assert sql("SELECT completed_at IS NULL FROM runs WHERE run_id='retry-test'") == "t"
            assert sql("SELECT count(*) FROM projection_events") == "4"
            assert sql("SELECT count(*) FROM observation_events_raw") == "4"
            sql(_send(6, "UR.G6", "PASSED", "Z"), expected_error="SOURCE_SEQUENCE_GAP")
            assert sql("SELECT last_sequence FROM observation_ingest_cursors") == "4"
        finally:
            subprocess.run(ctl + ["-m", "immediate", "stop"], env=env, check=True)
