"""Unattended, one-way import using the installed CRM transaction implementation."""

import argparse
import time
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile

import psycopg

from operations import AlreadyRunning, Health, acceptance_evidence, instance, readonly, session_id, utc
from reader import checked_inbox, dpapi, load_module, load_reader, postgres_category, write_json


class InboxAtCapacity(Exception):
    pass


def startup(args, *, check_acceptance=True):
    evidence = acceptance_evidence(args.runtime / "enrollment.json") if check_acceptance else None
    crm = load_module(args.runtime / "crm_sync.py", "ledger_crm")
    inbox = load_reader(args.runtime / "inbox.py", crm)
    credential = args.state / "credential" / "reader.dpapi"
    db = args.data / "leads.sqlite3"
    return evidence, crm, inbox, credential, db


def preflight(args):
    result_path = args.state / "worker" / ("credential-check.json" if args.credential_check else "preflight.json")
    phase = "startup_configuration"
    try:
        evidence, crm, inbox, credential, db = startup(args, check_acceptance=not args.credential_check)
        phase = "credential_access"
        password = dpapi(credential.read_bytes()).decode("utf-8")
        phase = "hosted_reader"
        rows = checked_inbox(inbox, password)
        if evidence:
            crm.validate(rows)
            if sum(row[0] == evidence["receipt_id"] for row in rows) != 1:
                raise ValueError("acceptance receipt missing")
        phase = "local_crm_access"
        with closing(readonly(db)) as connection:
            crm.check_schema(connection)
        # An existing file opened read-write without a write checks its ACL independently of SQLite.
        with db.open("r+b"):
            pass
        with NamedTemporaryFile(dir=db.parent, prefix="ledger-crm-acl-probe-") as probe:
            probe.write(b"local journal access check")
        write_json(result_path, {"result": "verified", "session_id": session_id(), "verified_utc": utc(),
                                 "credential_decrypted": True, "reader_permissions_verified": True,
                                 "transaction_read_only": True, "hosted_visible": len(rows),
                                 "acceptance_receipt_verified": bool(evidence),
                                 "crm_file_read_write_access": True})
        return 0
    except Exception as error:
        category = postgres_category(error) if isinstance(error, psycopg.Error) else phase
        write_json(result_path, {"result": "failed", "category": category, "session_id": session_id(), "checked_utc": utc()})
        return 1


def retry_delay(failures, interval):
    return min(5 * 2 ** min(failures, 6), min(interval, 300))


def poll_once(args, health):
    stage = "startup_configuration"
    try:
        _, crm, inbox, credential, db = startup(args)
        stage = "credential_access"
        password = dpapi(credential.read_bytes()).decode("utf-8")
        try:
            stage = "hosted_reader"
            rows = checked_inbox(inbox, password)
        finally:
            del password
        at_warning = len(rows) >= 80
        if at_warning and not health.values.get("inbox_capacity_warning"):
            health.log.warning("inbox_capacity_warning hosted_visible=%d limit=100", len(rows))
        health.publish(last_successful_hosted_connection=utc(), inbox_capacity_warning=at_warning,
                       inbox_capacity_blocked=len(rows) >= 100, hosted_visible=len(rows))
        if len(rows) >= 100:
            raise InboxAtCapacity()
        stage = "crm_reconciliation_or_write"
        with closing(crm.open_db(db)) as connection:
            counts = crm.sync(connection, rows)
            ledger_total, = connection.execute("SELECT count(*) FROM hosted_crm_sync_receipts").fetchone()
        health.healthy(last_successful_crm_synchronization=utc(), crm_receipt_total=ledger_total, **counts)
        if counts["new_leads"] or counts["matched_existing"]:
            health.log.info("crm_committed created=%d matched=%d total_receipts=%d", counts["new_leads"],
                            counts["matched_existing"], ledger_total)
        return args.interval
    except Exception as error:
        if isinstance(error, psycopg.Error):
            category = postgres_category(error)
        elif isinstance(error, InboxAtCapacity):
            category = "inbox_capacity_reconciliation_required"
        else:
            category = stage
        delay = retry_delay(health.values["consecutive_failures"], args.interval)
        health.failure(category, delay)
        return delay


def run(args, health):
    health.log.info("worker_started poll_seconds=%d", args.interval)
    while True:
        delay = poll_once(args, health)
        # Keep health fresh even if the configured poll interval is several minutes.
        deadline = time.monotonic() + delay
        while (remaining := deadline - time.monotonic()) > 0:
            time.sleep(min(remaining, 10))
            health.publish()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--runtime", required=True, type=Path)
    parser.add_argument("--interval", type=int, default=60, choices=range(15, 3601), metavar="15..3600")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--preflight", action="store_true")
    modes.add_argument("--credential-check", action="store_true")
    args = parser.parse_args()
    if args.preflight or args.credential_check:
        return preflight(args)
    try:
        with instance(args.state / "worker" / "worker.lock"):
            health = Health(args.state / "worker", "crm_worker")
            try:
                run(args, health)
            finally:
                health.publish(running=False, status="stopped")
    except AlreadyRunning:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
