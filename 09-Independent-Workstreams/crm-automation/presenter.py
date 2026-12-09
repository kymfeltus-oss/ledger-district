"""Owner desktop alerts backed by the committed local CRM receipt ledger."""

import argparse
import ctypes
import hashlib
import json
import sqlite3
import tkinter as tk
import winsound
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tkinter import ttk

from operations import AlreadyRunning, Health, instance, readonly, utc


class Alerts:
    def __init__(self, db):
        self.db = db
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS notification_state (
                digest TEXT PRIMARY KEY REFERENCES seen(digest) ON DELETE CASCADE,
                presented_at TEXT, owner_confirmed_at TEXT, acknowledged_at TEXT,
                sound_claimed_at TEXT, sound_played_at TEXT
            )""")

    def observe(self, receipts):
        digests = ((hashlib.sha256(receipt.encode("ascii")).hexdigest(),) for receipt, in receipts)
        with self.db:
            self.db.executemany("INSERT OR IGNORE INTO seen(digest) VALUES (?)", digests)
            self.db.execute("INSERT OR IGNORE INTO notification_state(digest) SELECT digest FROM seen")

    def pending(self):
        return self.db.execute("""SELECT seen.digest, presented_at, owner_confirmed_at FROM seen
            JOIN notification_state USING(digest) WHERE acknowledged=0 ORDER BY seen.rowid""").fetchall()

    def counts(self):
        return self.db.execute("""SELECT count(*), coalesce(sum(acknowledged),0),
            count(presented_at), count(owner_confirmed_at), max(presented_at), max(sound_played_at)
            FROM seen LEFT JOIN notification_state USING(digest)""").fetchone()

    def present(self, digest):
        with self.db:
            return self.db.execute("UPDATE notification_state SET presented_at=? WHERE digest=? AND presented_at IS NULL",
                                   (utc(), digest)).rowcount == 1

    def claim_sound(self, digest):
        with self.db:
            return self.db.execute("""UPDATE notification_state SET sound_claimed_at=?
                WHERE digest=? AND presented_at IS NOT NULL AND sound_claimed_at IS NULL""", (utc(), digest)).rowcount == 1

    def record_sound(self, digest):
        with self.db:
            self.db.execute("UPDATE notification_state SET sound_played_at=? WHERE digest=?", (utc(), digest))

    def confirm(self, digest):
        with self.db:
            return self.db.execute("""UPDATE notification_state SET owner_confirmed_at=?
                WHERE digest=? AND presented_at IS NOT NULL AND owner_confirmed_at IS NULL""", (utc(), digest)).rowcount == 1

    def acknowledge(self, digest):
        with self.db:
            acknowledged = self.db.execute("""UPDATE notification_state SET acknowledged_at=?
                WHERE digest=? AND owner_confirmed_at IS NOT NULL AND acknowledged_at IS NULL""", (utc(), digest)).rowcount
            if acknowledged:
                self.db.execute("UPDATE seen SET acknowledged=1 WHERE digest=?", (digest,))
            return bool(acknowledged)


def interactive_desktop():
    user32 = ctypes.windll.user32
    user32.OpenInputDesktop.restype = ctypes.c_void_p
    user32.CloseDesktop.argtypes = [ctypes.c_void_p]
    desktop = user32.OpenInputDesktop(0, False, 0x0001)
    if not desktop:
        return False
    try:
        name = ctypes.create_unicode_buffer(128)
        return bool(user32.GetUserObjectInformationW(ctypes.c_void_p(desktop), 2, name,
                                                       ctypes.sizeof(name), None) and name.value.lower() == "default")
    finally:
        user32.CloseDesktop(desktop)


class Presenter:
    def __init__(self, window, data, state, alerts, health):
        self.window = window
        self.data = data
        self.state = state
        self.alerts = alerts
        self.health = health
        self.pending = []
        self.current = None
        window.title("Ledger District | Owner alerts")
        window.geometry("490x340")
        window.minsize(440, 310)
        window.protocol("WM_DELETE_WINDOW", window.iconify)
        self.count = tk.StringVar(value="Checking the local CRM")
        self.status = tk.StringVar(value="Starting")
        ttk.Label(window, textvariable=self.count, padding=(14, 12)).pack(anchor="w")
        self.listbox = tk.Listbox(window, height=7, exportselection=False)
        self.listbox.pack(fill="both", expand=True, padx=14)
        self.listbox.bind("<<ListboxSelect>>", self.select)
        buttons = ttk.Frame(window, padding=12)
        buttons.pack(fill="x")
        self.confirm_button = ttk.Button(buttons, text="Confirm receipt", command=self.confirm)
        self.confirm_button.pack(side="left")
        self.ack_button = ttk.Button(buttons, text="Acknowledge", command=self.acknowledge)
        self.ack_button.pack(side="left", padx=8)
        ttk.Label(window, textvariable=self.status, wraplength=440, padding=(14, 0, 14, 10)).pack(anchor="w")

    def select(self, _event=None):
        indexes = self.listbox.curselection()
        self.current = self.pending[indexes[0]][0] if indexes else None
        self.update_controls()

    def update_controls(self):
        selected = next((item for item in self.pending if item[0] == self.current), None)
        self.confirm_button.configure(state="normal" if selected and selected[1] and not selected[2] else "disabled")
        self.ack_button.configure(state="normal" if selected and selected[2] else "disabled")

    def confirm(self):
        try:
            if self.current and self.alerts.confirm(self.current):
                self.health.log.info("owner_confirmed_alert_receipt")
            self.refresh()
        except Exception:
            self.health.failure("owner_confirmation_state", 5)

    def acknowledge(self):
        try:
            if self.current and self.alerts.acknowledge(self.current):
                self.health.log.info("owner_acknowledged_alert")
            self.refresh()
        except Exception:
            self.health.failure("owner_acknowledgment_state", 5)

    def show_pending(self):
        self.window.deiconify()
        self.window.lift()
        self.window.attributes("-topmost", True)
        self.window.after(3500, lambda: self.window.attributes("-topmost", False))

    def refresh(self):
        with closing(readonly(self.data / "leads.sqlite3")) as crm:
            self.alerts.observe(crm.execute("SELECT receipt_id FROM hosted_crm_sync_receipts ORDER BY rowid"))
        pending = self.alerts.pending()
        new = {row[0] for row in pending} - {row[0] for row in self.pending}
        if pending != self.pending:
            old = self.current
            self.pending = pending
            self.listbox.delete(0, tk.END)
            for digest, _, confirmed in pending:
                self.listbox.insert(tk.END, f"Website inquiry {digest[:12].upper()}" + (" | Receipt confirmed" if confirmed else ""))
            if pending:
                selected = next((i for i, row in enumerate(pending) if row[0] == old), 0)
                self.listbox.selection_set(selected)
            self.select()
        if new:
            self.show_pending()
        if self.current and self.window.winfo_viewable() and interactive_desktop():
            if self.alerts.present(self.current):
                self.health.log.info("alert_window_visible")
            if self.alerts.claim_sound(self.current):
                try:
                    winsound.MessageBeep(winsound.MB_ICONASTERISK)
                    self.alerts.record_sound(self.current)
                    self.health.log.info("alert_sound_requested_successfully")
                except RuntimeError:
                    self.health.log.warning("alert_sound_failed_visual_remains_pending")
        total, ack, presented, confirmed, last, sound = self.alerts.counts()
        self.count.set(f"{total - ack} pending website inquiry alerts")
        self.status.set(self.worker_status())
        self.health.healthy(pending_alerts=total - ack, acknowledged_alerts=ack, presented_alerts=presented,
                            owner_confirmed_alerts=confirmed, last_successful_notification_presentation=last,
                            last_successful_sound_request=sound)

    def worker_status(self):
        try:
            worker = json.loads((self.state / "worker" / "health.json").read_text(encoding="utf-8"))
            heartbeat = datetime.fromisoformat(worker["last_heartbeat"])
            if not worker["running"] or (datetime.now(timezone.utc) - heartbeat).total_seconds() > 60:
                return "CRM worker heartbeat is stale. Check Ledger District operations."
            if worker.get("failure_category"):
                return "CRM is retrying. " + worker["failure_category"].replace("_", " ").capitalize() + "."
            if worker.get("inbox_capacity_warning"):
                return "Hosted inbox is nearing its receipt limit. Reconciliation may be required."
            return "CRM worker is active."
        except (OSError, KeyError, ValueError):
            return "CRM worker health is unavailable."

    def tick(self):
        try:
            self.refresh()
        except Exception:
            self.status.set("Alert state could not be checked. Retrying in five seconds.")
            self.health.failure("local_alert_state", 5)
        self.window.after(5000, self.tick)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    args = parser.parse_args()
    try:
        with instance(args.data / "owner-alerts" / "monitor.lock"):
            health = Health(args.state / "presenter", "owner_presenter")
            try:
                with closing(sqlite3.connect(args.data / "owner-alerts" / "alerts.sqlite3", timeout=5)) as db:
                    window = tk.Tk()
                    presenter = Presenter(window, args.data, args.state, Alerts(db), health)
                    presenter.tick()
                    window.mainloop()
            except Exception:
                health.log.error("presenter_initialization_failed")
                health.publish(running=False, status="failed", failure_category="presenter_initialization")
                return 1
            finally:
                if health.values["running"]:
                    health.publish(running=False, status="stopped")
    except AlreadyRunning:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
