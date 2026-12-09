"""Compare the original acceptance reference and report time to the restricted hosted inbox."""

import argparse
import json
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg

from enroll_reader import ACCEPTANCE_REFERENCE, reconcile
from reader import checked_inbox, dpapi, load_module, load_reader, postgres_category, write_json


def normalize(value):
    return "".join(char for char in unicodedata.normalize("NFKC", value).casefold() if char.isalnum())


def compare(rows, report_time):
    reference = normalize(ACCEPTANCE_REFERENCE)
    token = normalize(ACCEPTANCE_REFERENCE.rsplit(maxsplit=1)[-1])
    count = {
        "hosted_accepted_receipts_visible": len(rows),
        "at_recent_inbox_limit": len(rows) >= 100,
        "exact_name_matches": 0,
        "normalized_name_matches": 0,
        "token_in_linked_name_matches": 0,
        "token_in_linked_email_matches": 0,
        "token_in_receipt_id_matches": 0,
        "receipts_up_to_report_time": 0,
        "receipts_0_to_60_minutes_before_report": 0,
        "receipts_0_to_24_hours_before_report": 0,
        "receipts_0_to_7_days_before_report": 0,
        "receipts_after_report_time": 0,
        "window_and_reference_matches": 0,
    }
    strong_matches = []
    eligible = []
    for row in rows:
        receipt, received, name, email, *_ = row
        received = datetime.fromisoformat(received.replace("Z", "+00:00"))
        age = report_time - received
        normalized = normalize(name) == reference
        in_name, in_email, in_id = (token in normalize(field) for field in (name, email, receipt))
        count["exact_name_matches"] += name == ACCEPTANCE_REFERENCE
        count["normalized_name_matches"] += normalized
        count["token_in_linked_name_matches"] += in_name
        count["token_in_linked_email_matches"] += in_email
        count["token_in_receipt_id_matches"] += in_id
        count["receipts_up_to_report_time"] += age >= timedelta()
        count["receipts_0_to_60_minutes_before_report"] += timedelta() <= age <= timedelta(hours=1)
        count["receipts_0_to_24_hours_before_report"] += timedelta() <= age <= timedelta(days=1)
        count["receipts_0_to_7_days_before_report"] += timedelta() <= age <= timedelta(days=7)
        count["receipts_after_report_time"] += age < timedelta()
        if normalized or in_name or in_email or in_id:
            strong_matches.append(receipt)
            if -timedelta(minutes=2) <= age <= timedelta(days=7):
                eligible.append(receipt)
    count["window_and_reference_matches"] = len(eligible)
    unique = eligible[0] if len(rows) < 100 and len(eligible) == len(strong_matches) == 1 else None
    return count, unique


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--inbox", required=True, type=Path)
    parser.add_argument("--report-time", required=True, type=datetime.fromisoformat)
    parser.add_argument("--wait-seconds", type=int, default=0, choices=range(61), metavar="0..60")
    args = parser.parse_args()
    if args.report_time.utcoffset() is None:
        parser.error("report time requires an explicit UTC offset")
    state = args.data / "automation"
    credential = state / "credential" / "reader.dpapi"
    deadline = time.monotonic() + args.wait_seconds
    while not credential.is_file() and time.monotonic() < deadline:
        time.sleep(2)
    if not credential.is_file():
        print("Awaiting masked reader enrollment.")
        return 3
    try:
        crm = load_module(args.data / "crm-sync" / "crm_sync.py", "ledger_crm")
        inbox = load_reader(args.inbox, crm)
        password = dpapi(credential.read_bytes()).decode("utf-8")
        try:
            rows = checked_inbox(inbox, password)
        finally:
            del password
        counts, receipt = compare(rows, args.report_time)
        evidence = {
            "checked_utc": datetime.now(timezone.utc).isoformat(),
            "report_time": args.report_time.isoformat(),
            "authenticated": True,
            "reader_permissions_verified": True,
            "transaction_read_only": True,
            "unique_original_match_verified": False,
            **counts,
        }
        if receipt:
            crm.validate(rows)
            enrollment = reconcile(args.data, crm, rows, receipt)
            if enrollment:
                enrollment["match_method"] = "unique_reference_token_and_approximate_report_window"
                write_json(state / "enrollment.json", enrollment)
                write_json(state / "enrollment-status.json", {"result": "verified"})
                evidence["unique_original_match_verified"] = True
        write_json(state / "hosted-reconciliation.json", evidence)
        print(json.dumps(evidence, indent=2, sort_keys=True))
        return 0
    except psycopg.Error as error:
        print("Hosted reconciliation failed:", postgres_category(error))
    except Exception as error:
        print("Hosted reconciliation failed:", type(error).__name__)
    return 4


if __name__ == "__main__":
    raise SystemExit(main())
