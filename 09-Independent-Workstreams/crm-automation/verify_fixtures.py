"""Exercise worker recovery and alert persistence using private, synthetic SQLite fixtures."""

import argparse
import hashlib
import logging
import sqlite3
import tempfile
import unittest
import uuid
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import psycopg

import worker
from operations import AlreadyRunning, instance
from presenter import Alerts
from reader import dpapi, load_module
from reconcile_hosted import compare


class FixtureHealth:
    def __init__(self):
        self.values = {"consecutive_failures": 0, "retry_count": 0}
        self.log = logging.getLogger("ledger_fixture")
        self.log.addHandler(logging.NullHandler())

    def publish(self, **values):
        self.values.update(values)

    def failure(self, category, delay):
        self.values["failure_category"] = category
        self.values["consecutive_failures"] += 1
        self.values["retry_count"] += 1

    def healthy(self, **values):
        self.publish(consecutive_failures=0, failure_category=None, **values)


def suite(crm, workspace):
    class Checks(unittest.TestCase):
        def setUp(self):
            directory = tempfile.TemporaryDirectory(dir=workspace)
            self.addCleanup(directory.cleanup)
            self.path = Path(directory.name)
            self.crm_db = self.path / "leads.sqlite3"
            self.alert_db = self.path / "alerts.sqlite3"
            self.credential = self.path / "fixture.dpapi"
            self.credential.write_bytes(dpapi(b"fixture-only", protect=True))
            with closing(sqlite3.connect(self.crm_db)) as db:
                db.executescript(crm.FIXTURE)
            with closing(sqlite3.connect(self.alert_db)) as db:
                db.execute("CREATE TABLE seen(digest TEXT PRIMARY KEY, acknowledged INTEGER NOT NULL DEFAULT 0)")
            receipt = str(uuid.uuid4())
            self.row = (receipt, "2026-12-08 12:00:00+00", "Fixture name", "fixture@example.invalid",
                        "Other", "new", "/consultation")
            self.digest = hashlib.sha256(receipt.encode("ascii")).hexdigest()

        def test_network_failure_recovery_replay_and_capacity(self):
            args = SimpleNamespace(interval=60)
            health = FixtureHealth()
            responses = [psycopg.OperationalError("connection timed out"), [self.row], [self.row], [self.row] * 100]
            with patch.object(worker, "startup", return_value=({}, crm, None, self.credential, self.crm_db)), \
                    patch.object(worker, "checked_inbox", side_effect=responses):
                self.assertEqual(worker.poll_once(args, health), 5)
                self.assertEqual(health.values["failure_category"], "timeout")
                self.assertEqual(worker.poll_once(args, health), 60)
                self.assertEqual(health.values["new_leads"], 1)
                self.assertEqual(health.values["consecutive_failures"], 0)
                self.assertEqual(worker.poll_once(args, health), 60)
                self.assertEqual(health.values["already_imported"], 1)
                worker.poll_once(args, health)
                self.assertEqual(health.values["failure_category"], "inbox_capacity_reconciliation_required")
            with closing(sqlite3.connect(self.crm_db)) as db:
                for table in ("leads", "hosted_crm_sync_receipts", "history", "connect_audit"):
                    self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 1)

        def test_signed_out_receipt_then_presentation_and_ack_persistence(self):
            with closing(sqlite3.connect(self.crm_db)) as db:
                crm.sync(db, [self.row])
            with closing(sqlite3.connect(self.crm_db)) as crm_db, closing(sqlite3.connect(self.alert_db)) as alerts_db:
                receipts = crm_db.execute("SELECT receipt_id FROM hosted_crm_sync_receipts").fetchall()
                alerts = Alerts(alerts_db)
                alerts.observe(receipts)
                alerts.observe(receipts)
                self.assertEqual(alerts.counts()[:4], (1, 0, 0, 0))
                self.assertFalse(alerts.acknowledge(self.digest))
                self.assertTrue(alerts.present(self.digest))
                self.assertTrue(alerts.claim_sound(self.digest))
                alerts.record_sound(self.digest)
                self.assertFalse(alerts.acknowledge(self.digest))
            with closing(sqlite3.connect(self.alert_db)) as db:
                alerts = Alerts(db)
                self.assertEqual(len(alerts.pending()), 1)
                self.assertFalse(alerts.present(self.digest))
                self.assertFalse(alerts.claim_sound(self.digest))
                self.assertTrue(alerts.confirm(self.digest))
                self.assertTrue(alerts.acknowledge(self.digest))
            with closing(sqlite3.connect(self.alert_db)) as db:
                alerts = Alerts(db)
                alerts.observe(receipts)
                self.assertEqual(alerts.pending(), [])
                self.assertEqual(alerts.counts()[:4], (1, 1, 1, 1))

        def test_single_instance(self):
            lock = self.path / "worker.lock"
            with instance(lock):
                with self.assertRaises(AlreadyRunning), instance(lock):
                    self.fail("Second process lock was allowed")
            with instance(lock):
                self.assertTrue(lock.is_file())

        def test_reconciliation_requires_reference_evidence_and_unique_receipt(self):
            report_time = datetime.fromisoformat("2026-12-08T12:42:00+00:00")
            counts, match = compare([self.row], report_time)
            self.assertEqual(counts["receipts_0_to_60_minutes_before_report"], 1)
            self.assertIsNone(match)
            linked_name = (self.row[0], self.row[1], "LD-owner acceptance RELEASEFIXTURE", *self.row[3:])
            self.assertEqual(compare([linked_name], report_time)[1], self.row[0])
            another_receipt = (str(uuid.uuid4()), *linked_name[1:])
            self.assertIsNone(compare([linked_name, another_receipt], report_time)[1])

    return unittest.defaultTestLoader.loadTestsFromTestCase(Checks)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--crm", required=True, type=Path)
    parser.add_argument("--fixture-parent", type=Path)
    args = parser.parse_args()
    result = unittest.TextTestRunner(verbosity=2).run(suite(load_module(args.crm, "fixture_crm"), args.fixture_parent))
    raise SystemExit(not result.wasSuccessful())
