"""Submit one explicitly authorized synthetic website inquiry and reconcile its receipt."""

import argparse
import json
import secrets
import string
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

import psycopg

from enroll_reader import reconcile
from reader import checked_inbox, dpapi, load_module, load_reader, postgres_category, write_json


ENDPOINT = "https://www.ledgerdistrict.com/api/website-inquiry"


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def utc():
    return datetime.now(timezone.utc).isoformat()


def fields(record):
    label = record.get("label", "LD Authorized CRM Acceptance " + record["marker"])
    return {"id": record["receipt_id"], "name": label,
            "email": "ld-crm-acceptance-" + record["marker"].lower() + "@example.invalid",
            "service": "general", "path": "/", "objective": "Other service inquiry",
            "preferred": "", "privacy": True, "website": ""}


def submit_once(path):
    record = {"receipt_id": str(uuid.uuid4()), "marker": "".join(secrets.choice(string.ascii_uppercase) for _ in range(10)),
              "label": "LD SYNTHETIC ACCEPTANCE TEST", "website_request_started_utc": utc(), "website_confirmed": False}
    # Claim the single authorized attempt before calling the endpoint. An uncertain outcome is read-only reconciled.
    with path.open("x", encoding="utf-8") as saved:
        json.dump(record, saved, indent=2)
    request = Request(ENDPOINT, json.dumps(fields(record)).encode("utf-8"), method="POST",
                      headers={"Content-Type": "application/json", "Origin": "https://www.ledgerdistrict.com"})
    try:
        with build_opener(NoRedirects()).open(request, timeout=20) as response:
            result = json.load(response)
            record.update(website_http_status=response.status,
                          website_response_utc=utc(),
                          website_confirmed=result.get("ok") is True and result.get("receipt_id") == record["receipt_id"])
    except HTTPError as error:
        record["website_http_status"] = error.code
    except (OSError, ValueError, URLError):
        record["website_request_outcome"] = "uncertain"
    write_json(path, record)
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--inbox", required=True, type=Path)
    parser.add_argument("--submit-authorized-once", action="store_true")
    args = parser.parse_args()
    state = args.data / "automation"
    attempt = state / "alternate-website-submission.json"
    try:
        crm = load_module(args.data / "crm-sync" / "crm_sync.py", "ledger_crm")
        inbox = load_reader(args.inbox, crm)
        password = dpapi((state / "credential" / "reader.dpapi").read_bytes()).decode()
        if args.submit_authorized_once:
            initial = checked_inbox(inbox, password)
            crm.validate(initial)
            record = submit_once(attempt)
        else:
            record = json.loads(attempt.read_text(encoding="utf-8"))
        expected = fields(record)
        result = {"alternate_website_http_status": record.get("website_http_status"),
                  "alternate_website_confirmed": record["website_confirmed"], "alternate_hosted_match": False,
                  "receipt_id": record["receipt_id"], "synthetic_label": expected["name"],
                  "website_request_started_utc": record["website_request_started_utc"],
                  "website_response_utc": record.get("website_response_utc")}
        for index in range(3):
            if index:
                time.sleep(5)
            rows = checked_inbox(inbox, password)
            crm.validate(rows)
            matched = [row for row in rows if row[0] == record["receipt_id"]]
            if len(matched) == 1:
                row = matched[0]
                if (row[2], row[3], row[4], row[6]) != (expected["name"], expected["email"], "Other", expected["path"]):
                    raise ValueError("synthetic receipt metadata mismatch")
                proof = reconcile(args.data, crm, rows, record["receipt_id"])
                proof.update(acceptance_subject="authorized_alternate", match_method="captured_website_receipt_uuid")
                write_json(state / "enrollment.json", proof)
                write_json(state / "enrollment-status.json", {"result": "verified", "acceptance_subject": "authorized_alternate"})
                result.update(alternate_hosted_match=True, transaction_read_only=True, reader_permissions_verified=True)
                result["hosted_received_at"] = datetime.fromisoformat(row[1]).astimezone(timezone.utc).isoformat()
                break
        result["checked_utc"] = utc()
        write_json(state / "alternate-hosted-verification.json", result)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0 if result["alternate_hosted_match"] else 3
    except psycopg.Error as error:
        print("Alternate acceptance check failed:", postgres_category(error))
    except Exception as error:
        print("Alternate acceptance check failed:", type(error).__name__)
    return 4


if __name__ == "__main__":
    raise SystemExit(main())
