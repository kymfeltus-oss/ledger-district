"""Collect local acceptance evidence for the owner-approved synthetic receipt."""

import argparse
import hashlib
import json
from contextlib import closing
from pathlib import Path

from operations import readonly, utc
from reader import write_json
from verify_alternate import fields


def local_acceptance(data):
    state = data / "automation"
    attempt = json.loads((state / "alternate-website-submission.json").read_text(encoding="utf-8"))
    expected = fields(attempt)
    receipt = expected["id"]
    digest = hashlib.sha256(receipt.encode("ascii")).hexdigest()
    with closing(readonly(data / "leads.sqlite3")) as crm:
        receipts = crm.execute("""SELECT r.lead_id, r.new_lead, l.name, l.email, l.service
            FROM hosted_crm_sync_receipts r LEFT JOIN leads l ON r.lead_id=l.id WHERE r.receipt_id=?""", (receipt,)).fetchall()
        audit, = crm.execute("SELECT count(*) FROM connect_audit WHERE kind='hosted_inquiry_imported' AND entity_id=?",
                             (receipt,)).fetchone()
        matching_leads, = crm.execute("SELECT count(*) FROM leads WHERE lower(email)=? AND service='other'",
                                       (expected["email"],)).fetchone()
    with closing(readonly(data / "owner-alerts" / "alerts.sqlite3")) as alerts:
        seen = alerts.execute("SELECT acknowledged FROM seen WHERE digest=?", (digest,)).fetchall()
        has_state = alerts.execute("SELECT 1 FROM sqlite_schema WHERE name='notification_state'").fetchone()
        timestamps = alerts.execute("""SELECT presented_at, owner_confirmed_at, acknowledged_at, sound_played_at
            FROM notification_state WHERE digest=?""", (digest,)).fetchone() if has_state else None
    associated = len(receipts) == 1 and receipts[0][3:] == (expected["email"], "other")
    if associated and receipts[0][1]:
        associated = receipts[0][2] == expected["name"]
    return {"checked_utc": utc(), "receipt_id": receipt, "alert_reference": digest[:12].upper(),
            "crm_receipt_count": len(receipts),
            "crm_audit_count": audit, "matching_lead_count": matching_leads,
            "correct_lead_association": associated, "new_lead_created": bool(associated and receipts[0][1]),
            "alert_record_count": len(seen), "presented_at": timestamps[0] if timestamps else None,
            "owner_confirmed_at": timestamps[1] if timestamps else None,
            "acknowledged_at": timestamps[2] if timestamps else None,
            "sound_requested_at": timestamps[3] if timestamps else None,
            "acknowledgment_recorded": len(seen) == 1 and bool(seen[0][0]) and bool(timestamps and timestamps[2])}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    args = parser.parse_args()
    evidence = local_acceptance(args.data)
    write_json(args.data / "automation" / "local-acceptance.json", evidence)
    print(json.dumps(evidence, indent=2, sort_keys=True))
