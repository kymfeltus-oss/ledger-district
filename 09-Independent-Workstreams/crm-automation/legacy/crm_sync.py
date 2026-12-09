"""Ledger District Phase 3G.6A: one-way, local CRM import of accepted production receipts."""
import argparse
import hashlib
import re
import sqlite3
import sys
import tempfile
import time
import unittest
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

SERVICES = {'QuickBooks Rescue':'cleanup','Catch-Up Bookkeeping':'catchup','Monthly Bookkeeping':'monthly','Year-End Financial Cleanup':'yearend','QuickBooks Setup':'setup','Financial Reporting':'reporting','Fractional Controller':'controller','Fractional CFO':'cfo','Financial Automation':'automation','Systems Integration':'integration','Systems Implementation':'implementation','Professional Consultation':'paid','QuickBooks Health Check':'other','Cash Flow Diagnostic':'other','Business Financial Health Review':'other','Financial Systems Assessment':'other','Professional Partnerships':'other','Other':'other'}
PATHS = {'/','/quickbooks-rescue','/catch-up-bookkeeping','/monthly-bookkeeping','/year-end-cleanup','/quickbooks-setup','/financial-reporting','/fractional-controller','/fractional-cfo','/financial-automation','/systems-integration','/systems-implementation','/consultation'}
LEAD_COLS = {'id','created','name','email','company','service','source','campaign','objective','urgency','status','followup','preferred','updated'}
DDL = '''CREATE TABLE IF NOT EXISTS hosted_crm_sync_receipts (
 receipt_id TEXT PRIMARY KEY, lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
 received_at TEXT NOT NULL, service_title TEXT NOT NULL, landing_path TEXT NOT NULL,
 imported_at TEXT NOT NULL, new_lead INTEGER NOT NULL CHECK(new_lead IN (0,1)))'''
EXPECTED_INBOX = '7e18bbcb313b229309cb8e4aa56c269ac89aa5478b3465dbd35ca0b50955d6c7'
class SyncError(Exception): pass

def utc(): return datetime.now(timezone.utc).isoformat(timespec='seconds')
def validate(rows):
    if not isinstance(rows,(list,tuple)): raise SyncError('Invalid inbox result')
    if len(rows)>=100: raise SyncError('Inbox capacity reached; stop and reconcile full hosted history before importing')
    out=[]; seen=set()
    for row in rows:
        if not isinstance(row,(list,tuple)) or len(row)!=7: raise SyncError('Invalid receipt shape')
        rid,received,name,email,title,status,path=row
        if not all(isinstance(x,str) for x in row): raise SyncError('Invalid receipt fields')
        try:
            if str(uuid.UUID(rid))!=rid or rid in seen: raise ValueError()
            stamp=datetime.fromisoformat(received.replace('Z','+00:00'))
            if stamp.tzinfo is None: raise ValueError()
        except ValueError: raise SyncError('Invalid or repeated receipt identity') from None
        if not 1<=len(name)<=100 or any(ord(c)<32 for c in name) or not name.strip(): raise SyncError('Invalid customer field')
        if len(email)>254 or email!=email.strip().lower() or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',email): raise SyncError('Invalid contact field')
        if title not in SERVICES or path not in PATHS: raise SyncError('Unknown service or landing page')
        seen.add(rid);out.append((rid,stamp.astimezone(timezone.utc).isoformat(),name,email,title,path))
    return sorted(out,key=lambda r:(r[1],r[0]))

def open_db(path):
    p=Path(path).resolve(strict=True)
    c=sqlite3.connect(p.as_uri()+'?mode=rw',uri=True,timeout=10)
    c.execute('PRAGMA foreign_keys=ON')
    return c

def check_schema(c):
    if c.execute('PRAGMA user_version').fetchone()[0]!=1: raise SyncError('Unexpected local database version')
    def cols(t): return {r[1] for r in c.execute('PRAGMA table_info('+t+')')}
    if cols('leads')!=LEAD_COLS or not {'lead_id','at','kind','detail'}<=cols('history') or not {'at','kind','entity_id','detail'}<=cols('connect_audit'): raise SyncError('Unexpected CRM schema')
    if cols('hosted_crm_sync_receipts') and cols('hosted_crm_sync_receipts')!={'receipt_id','lead_id','received_at','service_title','landing_path','imported_at','new_lead'}: raise SyncError('Unexpected sync ledger schema')

def sync(c,rows):
    batch=validate(rows) # Validate every row before modifying anything.
    counts={'hosted_visible':len(batch),'new_leads':0,'matched_existing':0,'already_imported':0}
    with c:
        c.execute('BEGIN IMMEDIATE');check_schema(c);c.execute(DDL)
        for rid,received,name,email,title,path in batch:
            prior=c.execute('SELECT received_at,service_title,landing_path FROM hosted_crm_sync_receipts WHERE receipt_id=?',(rid,)).fetchone()
            if prior:
                if tuple(prior)!=(received,title,path): raise SyncError('Receipt metadata changed; manual review required')
                counts['already_imported']+=1;continue
            service=SERVICES[title]
            matches=c.execute('SELECT id FROM leads WHERE lower(email)=? AND service=?',(email,service)).fetchall()
            if len(matches)>1: raise SyncError('Ambiguous local lead match; manual review required')
            t=utc(); new=not matches
            lid='LD-'+uuid.uuid4().hex.upper() if new else matches[0][0]
            if new:
                c.execute('INSERT INTO leads(id,created,name,email,company,service,source,campaign,objective,urgency,status,followup,preferred,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(lid,received,name,email,'',service,'unknown',None,'Other service inquiry','unknown','new',None,None,t))
            c.execute('INSERT INTO hosted_crm_sync_receipts(receipt_id,lead_id,received_at,service_title,landing_path,imported_at,new_lead) VALUES(?,?,?,?,?,?,?)',(rid,lid,received,title,path,t,int(new)))
            detail='Hosted receipt imported; '+('new lead' if new else 'matched existing lead; owner fields preserved')+'; original objective/date not exposed by inbox; no booking or payment.'
            c.execute('INSERT INTO history(lead_id,at,kind,detail) VALUES(?,?,?,?)',(lid,t,'hosted_inquiry_imported',detail))
            c.execute('INSERT INTO connect_audit(at,kind,entity_id,detail) VALUES(?,?,?,?)',(t,'hosted_inquiry_imported',rid,detail))
            counts['new_leads' if new else 'matched_existing']+=1
    return counts

def backup(path,directory):
    directory.mkdir(parents=True,exist_ok=True)
    target=directory/('pre-hosted-crm-sync-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+uuid.uuid4().hex[:8]+'.sqlite3')
    try:
        with closing(open_db(path)) as src, closing(sqlite3.connect(target)) as dst:
            src.backup(dst)
            if dst.execute('PRAGMA integrity_check').fetchone()[0]!='ok': raise SyncError('Backup integrity check failed')
    except Exception:
        target.unlink(missing_ok=True);raise
    return target

# Fixture schema mirrors the installed lead and Connect audit schemas.
FIXTURE='''PRAGMA user_version=1;
CREATE TABLE campaigns(id TEXT PRIMARY KEY,name TEXT NOT NULL,landing_url TEXT NOT NULL);
CREATE TABLE leads(id TEXT PRIMARY KEY, created TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, company TEXT NOT NULL, service TEXT NOT NULL, source TEXT NOT NULL, campaign TEXT REFERENCES campaigns(id), objective TEXT NOT NULL, urgency TEXT NOT NULL, status TEXT NOT NULL, followup TEXT, preferred TEXT, updated TEXT NOT NULL, UNIQUE(email,service));
CREATE TABLE history(id INTEGER PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(id), at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE connect_audit(id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL, detail TEXT NOT NULL);'''
class Tests(unittest.TestCase):
    def setUp(self):
        self.c=sqlite3.connect(':memory:');self.c.execute('PRAGMA foreign_keys=ON');self.c.executescript(FIXTURE)
    def tearDown(self): self.c.close()
    def row(self,email='fixture@example.invalid',title='Professional Consultation'):
        return (str(uuid.uuid4()),'2026-12-08 12:00:00+00','Fixture Customer',email,title,'new','/consultation')
    def count(self,t):return self.c.execute('SELECT count(*) FROM '+t).fetchone()[0]
    def test_empty(self): self.assertEqual(sync(self.c,[])['new_leads'],0);self.assertEqual(self.count('leads'),0)
    def test_new_and_retry(self):
        r=self.row();self.assertEqual(sync(self.c,[r])['new_leads'],1);self.assertEqual(sync(self.c,[r])['already_imported'],1);self.assertEqual(self.count('history'),1);self.assertEqual(self.count('connect_audit'),1)
    def test_existing_preserved(self):
        r=self.row();sync(self.c,[r]);self.c.execute("UPDATE leads SET status='qualified',name='Owner Name',followup='2026-12-20'");self.c.commit();before=self.c.execute('SELECT * FROM leads').fetchone();self.assertEqual(sync(self.c,[self.row()])['matched_existing'],1);self.assertEqual(self.c.execute('SELECT * FROM leads').fetchone(),before)
    def test_separate_service(self):
        self.assertEqual(sync(self.c,[self.row(),self.row(title='Monthly Bookkeeping')])['new_leads'],2)
    def test_invalid_atomic(self):
        with self.assertRaises(SyncError):sync(self.c,[self.row(),self.row(title='Unknown')])
        self.assertEqual(self.count('leads'),0)
    def test_limit(self):
        with self.assertRaises(SyncError):sync(self.c,[self.row() for _ in range(100)])
        self.assertEqual(self.count('leads'),0)
    def test_conflict(self):
        r=self.row();sync(self.c,[r]);changed=list(r);changed[-1]='/'
        with self.assertRaises(SyncError):sync(self.c,[self.row('new@example.invalid'),changed])
        self.assertEqual(self.count('leads'),1)
    def test_rollback(self):
        self.c.execute("CREATE TRIGGER fail_audit BEFORE INSERT ON connect_audit BEGIN SELECT RAISE(ABORT,'fixture'); END")
        with self.assertRaises(sqlite3.IntegrityError):sync(self.c,[self.row()])
        self.assertEqual(self.count('leads'),0);self.assertEqual(self.count('history'),0)
    def test_no_booking_or_fake_attribution(self):
        sync(self.c,[self.row()]);self.assertEqual(self.c.execute('SELECT source,campaign,preferred,urgency,objective FROM leads').fetchone(),('unknown',None,None,'unknown','Other service inquiry'))
    def test_backup(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'fixture.sqlite3'
            with closing(sqlite3.connect(p)) as c: self.c.backup(c)
            b=backup(p,Path(d)/'backups')
            with closing(sqlite3.connect(b)) as c: check_schema(c)


def main():
    p=argparse.ArgumentParser();p.add_argument('--test',action='store_true');p.add_argument('--root',type=Path);p.add_argument('--db',type=Path);p.add_argument('--backups',type=Path);a=p.parse_args()
    if a.test:
        result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests));return 0 if result.wasSuccessful() else 1
    if not all((a.root,a.db,a.backups)) or not sys.stdin.isatty(): raise SyncError('Interactive local startup required')
    source=a.root/'09-Independent-Workstreams'/'hosted-inbox'/'inbox.py'
    if hashlib.sha256(source.read_bytes()).hexdigest()!=EXPECTED_INBOX: raise SyncError('Hosted inbox integrity mismatch')
    with closing(open_db(a.db)) as c: check_schema(c)
    sys.path.insert(0,str(source.parent));import inbox
    password=inbox.secret('Existing ld_prod_reader password (hidden): ')
    rows=inbox.load(inbox.HOST,password);validate(rows)
    print('HOSTED CONNECTION: PASS; visible receipts:',len(rows),flush=True)
    print('Local CRM will store customer contact data. Establish retention/deletion handling for local copies and backups. Existing owner fields remain unchanged. This is a one-way sync, not a booking or payment process.')
    if input('Type SYNC to authorize local imports and a private SQLite backup, or Enter to cancel: ')!='SYNC':print('Cancelled; no CRM changes.');return 0
    target=backup(a.db,a.backups);print('Private backup saved:',target,flush=True)
    try:
        while True:
            # Fetch fresh rows each cycle, and do not import an old snapshot after consent.
            rows=inbox.load(inbox.HOST,password)
            with closing(open_db(a.db)) as c: result=sync(c,rows)
            print(utc(), 'SYNC PASS', ' '.join(f'{k}={v}' for k,v in result.items()),flush=True)
            time.sleep(60)
    except KeyboardInterrupt: print('\nSync stopped; committed imports retained.');return 0

if __name__=='__main__':
    try: sys.exit(main())
    except SyncError as e: print('SYNC STOPPED:',str(e),file=sys.stderr);sys.exit(1)
    except Exception as e: print('SYNC STOPPED:',type(e).__name__,'SQLSTATE:',getattr(e,'sqlstate',None),file=sys.stderr);sys.exit(1)