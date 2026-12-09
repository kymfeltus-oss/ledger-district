"""Read sanitized operational health and count committed alerts, including during sign-out."""

import argparse
import hashlib
import json
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from operations import readonly


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}


def process_health(path):
    values = load(path)
    heartbeat = values.get("last_heartbeat")
    if not heartbeat:
        return {"status": "not_started", "heartbeat_fresh": False}
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(heartbeat)).total_seconds()
    return {**values, "heartbeat_fresh": 0 <= age <= 60,
            "status": "stale" if age > 60 and values.get("running") else values.get("status")}


def inspect(data):
    state = data / "automation"
    with closing(readonly(data / "leads.sqlite3")) as crm:
        receipts = {hashlib.sha256(receipt.encode("ascii")).hexdigest() for receipt, in crm.execute(
            "SELECT receipt_id FROM hosted_crm_sync_receipts"
        )}
    with closing(readonly(data / "owner-alerts" / "alerts.sqlite3")) as alerts:
        seen = dict(alerts.execute("SELECT digest, acknowledged FROM seen"))
        acknowledged = {digest for digest in receipts if seen.get(digest) == 1}
    enrollment = load(state / "enrollment.json")
    return {
        "worker": process_health(state / "worker" / "health.json"),
        "presenter": process_health(state / "presenter" / "health.json"),
        "committed_crm_receipts": len(receipts),
        "corresponding_alert_records": len(receipts & seen.keys()),
        "pending_alerts_including_unprojected_crm_receipts": len(receipts - acknowledged),
        "acknowledged_alerts": len(acknowledged),
        "acceptance_receipt_verified": enrollment.get("hosted_match_count") == 1,
        "original_hosted_receipt_verified": enrollment.get("hosted_match_count") == 1
        and enrollment.get("acceptance_subject", "original") == "original",
        "acceptance_subject": enrollment.get("acceptance_subject"),
        "enrollment_status": load(state / "enrollment-status.json"),
        "installation_status": load(state / "install-status.json"),
        "noninteractive_credential_check": load(state / "worker" / "credential-check.json"),
        "noninteractive_reader_preflight": load(state / "worker" / "preflight.json"),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    print(json.dumps(inspect(parser.parse_args().data), indent=2, sort_keys=True))
