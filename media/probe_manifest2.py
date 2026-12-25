import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
from pathlib import Path
d = Path(DB)
import glob, os
mfs = glob.glob(DB + '/MANIFEST-*')
print("MANIFEST files:", [(os.path.basename(m), os.path.getsize(m)) for m in mfs])
mf = sorted(mfs)[-1]
data = open(mf,'rb').read()
print("manifest size:", len(data))
stats={}
recs = list(L.iter_log_records(data, stats))
print("log_records parsed:", len(recs), "stats:", stats)
# count VersionEdit and show last few
vedits=[]
for typ,payload in recs:
    if typ in (L.LOG_FULL, L.LOG_LAST):
        p = L.parse_version_edit(payload)
        if p is not None: vedits.append(p)
print("VersionEdits parsed:", len(vedits))
if vedits:
    last = vedits[-1]
    print("LAST edit: files=", len(last['files']), "deleted=", len(last['deleted']), "log_number=", last['log_number'], "next_file=", last['next_file_number'], "last_seq=", last['last_sequence'])
# replay trajectory
files={}; deleted=set()
for i,p in enumerate(vedits):
    for num,meta in p['files'].items(): files[num]=meta
    for dd in p['deleted']: files.pop(dd,None); deleted.add(dd)
    if i%200==0 or i==len(vedits)-1:
        print(f"  after edit {i}: files={len(files)} deleted={len(deleted)}")
print("FINAL replay files:", len(files))
# old approach: last edit files minus last deleted
last = vedits[-1] if vedits else {}
old = dict(last.get('files',{}))
for dd in last.get('deleted',[]): old.pop(dd,None)
print("OLD last-edit active:", len(old))
