"""The Q0 bridge binds qualification to the exact observed Run prefix."""
import unittest
from unittest.mock import patch

from dw_observation.qualification_gwc_q0 import CurrentProjectionReader, subject_from_row
from dw_observation.qualification_models import DwoRunId, subject_digest


class Q0ProjectionSubjectTest(unittest.TestCase):
    def setUp(self):
        self.run_id = DwoRunId("run-1")
        self.row = {
            "run_id": self.run_id.value, "source_system": "gwc", "source_sha": "a" * 40,
            "projection_ordinal": 7, "sequence": 7, "source_digest": "sha256:" + "b" * 64,
            "lifecycle_profile": {"id": "gwc.universal-run.v2", "version": 2},
            "read_only_projection": True,
        }

    def test_current_subject_changes_with_source_sha_durable_position_or_state(self):
        expected = subject_digest(subject_from_row(self.row, self.run_id, "owner/gwc"))
        for update in (
            {"source_sha": "c" * 40},
            {"projection_ordinal": 8},
            {"source_digest": "sha256:" + "d" * 64},
        ):
            with self.subTest(update=update):
                current = subject_from_row({**self.row, **update}, self.run_id, "owner/gwc")
                self.assertNotEqual(expected, subject_digest(current))

    def test_refuses_foreign_run_and_non_read_only_projection(self):
        for update in ({"run_id": "another"}, {"read_only_projection": False}, {"source_system": "fixture"}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                subject_from_row({**self.row, **update}, self.run_id, "owner/gwc")

    def test_unregistered_run_never_queries_the_source(self):
        reader = CurrentProjectionReader("http://127.0.0.1:1", "local-test-key", self.run_id, "owner/gwc")
        with patch.object(reader, "read_row") as read:
            self.assertIsNone(reader.read_current_subject(DwoRunId("another")))
            read.assert_not_called()
