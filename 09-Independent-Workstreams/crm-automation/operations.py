"""Shared on-disk health and single-instance controls for the Windows tasks."""

import ctypes
import json
import logging
import msvcrt
import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler

from reader import write_json


class AlreadyRunning(Exception):
    pass


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def session_id():
    session = ctypes.c_ulong()
    if not ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(session)):
        raise ctypes.WinError()
    return session.value


@contextmanager
def instance(path):
    with path.open("a+b") as lock:
        if lock.tell() == 0:
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            if error.errno in (13, 36):
                raise AlreadyRunning() from error
            raise
        yield


def logger(directory):
    log = logging.getLogger(directory.name)
    log.setLevel(logging.INFO)
    handler = RotatingFileHandler(directory / "operational.log", maxBytes=1_000_000, backupCount=4,
                                  encoding="utf-8")
    formatter = logging.Formatter("%(asctime)sZ %(levelname)s %(message)s", datefmt="%Y-%m-%dT%H:%M:%S")
    formatter.converter = time.gmtime
    handler.setFormatter(formatter)
    log.addHandler(handler)
    return log


class Health:
    def __init__(self, directory, process):
        self.path = directory / "health.json"
        self.log = logger(directory)
        try:
            self.values = json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            self.values = {}
        self.values.update(process=process, pid=os.getpid(), session_id=session_id(),
                           started_utc=utc(), running=True, status="starting", failure_category=None,
                           consecutive_failures=0, retry_count=self.values.get("retry_count", 0))
        self.publish()

    def publish(self, **values):
        self.values.update(values, last_heartbeat=utc())
        try:
            write_json(self.path, self.values)
        except OSError:
            self.log.error("health_write_failed")

    def failure(self, category, retry_in):
        consecutive = self.values["consecutive_failures"] + 1
        self.publish(status="retrying", failure_category=category, retry_in_seconds=retry_in,
                     retry_count=self.values["retry_count"] + 1, consecutive_failures=consecutive)
        self.log.warning("retry category=%s consecutive=%d delay_seconds=%d", category, consecutive, retry_in)

    def healthy(self, **values):
        if self.values["consecutive_failures"]:
            self.log.info("recovered previous_category=%s", self.values["failure_category"])
        self.publish(status="healthy", failure_category=None, retry_in_seconds=None, consecutive_failures=0, **values)


def readonly(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)
    db.execute("PRAGMA query_only=ON")
    return db


def acceptance_evidence(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if (data.get("authenticated"), data.get("reader_permissions_verified"),
        data.get("transaction_read_only"), data.get("hosted_match_count")) != (True, True, True, 1):
        raise ValueError("acceptance gate")
    return data
