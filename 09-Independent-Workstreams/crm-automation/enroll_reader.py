"""Owner-interactive verification and enrollment. Never logs inquiry fields or the password."""

import argparse
import hashlib
import sqlite3
import tkinter as tk
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tkinter import messagebox, simpledialog

import psycopg

from reader import atomic_write, checked_inbox, dpapi, load_module, load_reader, postgres_category, write_json


ACCEPTANCE_REFERENCE = "LD Owner Acceptance RELEASEFIXTURE"


def reconcile(data, crm, rows, receipt_id=None):
    matches = [row for row in rows if row[0] == receipt_id] if receipt_id else [
        row for row in rows if row[2] == ACCEPTANCE_REFERENCE
    ]
    if len(matches) != 1:
        return None
    receipt = str(uuid.UUID(matches[0][0]))
    digest = hashlib.sha256(receipt.encode("ascii")).hexdigest()
    with closing(sqlite3.connect((data / "leads.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
        crm.check_schema(db)
        found = db.execute("SELECT lead_id FROM hosted_crm_sync_receipts WHERE receipt_id=?", (receipt,)).fetchone()
        candidates, = db.execute("SELECT count(*) FROM leads WHERE lower(email)=? AND service=?",
                                 (matches[0][3], crm.SERVICES[matches[0][4]])).fetchone()
        if candidates > 1 or (found and not db.execute("SELECT 1 FROM leads WHERE id=?", found).fetchone()):
            raise ValueError("local_reconciliation")
    with closing(sqlite3.connect((data / "owner-alerts" / "alerts.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
        alert = db.execute("SELECT acknowledged FROM seen WHERE digest=?", (digest,)).fetchone()
    return {
        "verified_utc": datetime.now(timezone.utc).isoformat(),
        "authenticated": True,
        "reader_permissions_verified": True,
        "transaction_read_only": True,
        "hosted_match_count": 1,
        "acceptance_subject": "original",
        "match_method": "owner_provided_website_receipt" if receipt_id else "exact_acceptance_reference",
        "hosted_visible": len(rows),
        "receipt_id": receipt,
        "local_lead_candidates": candidates,
        "local_receipt_present": bool(found),
        "local_alert_present": bool(alert),
        "local_alert_acknowledged": bool(alert and alert[0]),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--inbox", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--receipt", type=lambda value: str(uuid.UUID(value)))
    args = parser.parse_args()
    root = tk.Tk()
    root.withdraw()
    password = simpledialog.askstring(
        "Ledger District | Production reader",
        "Enter the existing ld_prod_reader password.\n"
        "This verifies the original inquiry read-only and enrolls the credential for Windows startup.",
        parent=root, show="*",
    )
    if not password:
        write_json(args.state / "enrollment-status.json", {"result": "cancelled"})
        return
    try:
        crm = load_module(args.data / "crm-sync" / "crm_sync.py", "ledger_crm")
        rows = checked_inbox(load_reader(args.inbox, crm), password)
        crm.validate(rows)
        atomic_write(args.state / "credential" / "reader.dpapi", dpapi(password.encode("utf-8"), protect=True))
        evidence = reconcile(args.data, crm, rows, args.receipt)
        exact = sum(row[2] == ACCEPTANCE_REFERENCE for row in rows)
        status = {
            "result": "reconciliation_required", "authenticated": True,
            "reader_permissions_verified": True, "transaction_read_only": True,
            "hosted_visible": len(rows), "exact_reference_matches": exact,
            "owner_provided_receipt_checked": args.receipt is not None,
        }
        if evidence is None:
            write_json(args.state / "enrollment-status.json", status)
        if evidence is None and args.receipt is None and rows:
            reference = simpledialog.askstring(
                "Ledger District | Original website receipt",
                f"The reader authenticated. {exact} exact matches were found among {len(rows)} visible receipts.\n"
                "If you have the original website confirmation, enter its 36-character receipt UUID.",
                parent=root,
            )
            if reference:
                status["owner_provided_receipt_checked"] = True
                evidence = reconcile(args.data, crm, rows, str(uuid.UUID(reference.strip())))
        if evidence is None:
            write_json(args.state / "enrollment-status.json", status)
            messagebox.showwarning("Ledger District", "The original receipt remains unverified. Activation is held.", parent=root)
            return
        write_json(args.state / "enrollment.json", evidence)
        write_json(args.state / "enrollment-status.json", {"result": "verified"})
        messagebox.showinfo("Ledger District", "One matching hosted inquiry was verified. The reader credential was protected.", parent=root)
    except Exception as error:
        if isinstance(error, psycopg.Error):
            category = postgres_category(error)
        elif isinstance(error, RuntimeError):
            category = "reader_permissions_or_inbox_validation"
        elif isinstance(error, ValueError) and str(error) in {
            "acceptance_match_count", "local_reconciliation", "inbox_integrity", "reader_identity",
        }:
            category = str(error)
        else:
            category = type(error).__name__
        write_json(args.state / "enrollment-status.json", {"result": "failed", "category": category})
        messagebox.showerror("Ledger District", f"Verification did not complete ({category}). No worker was activated.", parent=root)
    finally:
        del password
        root.destroy()


if __name__ == "__main__":
    main()
