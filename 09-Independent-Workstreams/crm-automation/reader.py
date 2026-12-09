"""Production-reader verification and Windows DPAPI credential protection."""

import ctypes
import hashlib
import importlib.util
import json
import os
from contextlib import closing
from ctypes import wintypes
from pathlib import Path
from tempfile import NamedTemporaryFile


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_byte))]


def dpapi(data, *, protect=False):
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_byte)))
    target = DataBlob()
    operation = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    operation.argtypes = [ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob)]
    operation.restype = wintypes.BOOL
    # LocalMachine scope allows a noninteractive LocalService task to use the blob.
    # The Windows ACL on the credential directory controls which accounts can read it.
    flags = 0x01 | (0x04 if protect else 0)
    try:
        if not operation(ctypes.byref(source), None, None, None, None, flags, ctypes.byref(target)):
            raise ctypes.WinError(ctypes.get_last_error())
        return ctypes.string_at(target.data, target.size)
    finally:
        ctypes.memset(buffer, 0, len(buffer))
        if target.data:
            ctypes.memset(target.data, 0, target.size)
            kernel32.LocalFree(target.data)


def atomic_write(path, data):
    with NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
        except BaseException:
            temp.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write_json(path, data):
    atomic_write(path, (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8"))


def load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_reader(inbox_path, crm):
    if hashlib.sha256(inbox_path.read_bytes()).hexdigest() != crm.EXPECTED_INBOX:
        raise ValueError("inbox_integrity")
    return load_module(inbox_path, "ledger_hosted_inbox")


def checked_inbox(inbox, password):
    with closing(inbox.connect(inbox.HOST, inbox.ROLE, password, True)) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_user, current_database(), current_setting('transaction_read_only')")
            if cursor.fetchone() != (inbox.ROLE, inbox.DB, "on"):
                raise ValueError("reader_identity")
            inbox.permissions(cursor)
            cursor.execute("SELECT * FROM ledger_district.read_inquiry_inbox()")
            return cursor.fetchall()


def postgres_category(error):
    state = getattr(error, "sqlstate", None) or ""
    message = str(error).lower()
    if state.startswith("28") or "password authentication failed" in message:
        return "authentication"
    if state == "42501":
        return "reader_permissions"
    if "certificate" in message or "ssl error" in message:
        return "tls"
    if "translate host name" in message or "getaddrinfo" in message:
        return "dns"
    if state == "57014" or "timeout" in message or "timed out" in message:
        return "timeout"
    return "hosted_connection"
