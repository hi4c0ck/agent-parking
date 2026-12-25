import sys, glob, os, re
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
from pathlib import Path
print("CURRENT:", open(DB+'/CURRENT').read().strip())
mfs = sorted(glob.glob(DB+'/MANIFEST-*'))
print("MANIFEST files:", [os.path.basename(m) for m in mfs])
cur = open(DB+'/CURRENT').read().strip()
curpath = DB+'/'+cur
data = open(curpath,'rb').read()
print("current manifest size:", len(data))
stats={}
vedits=[L.parse_version_edit(p) for t,p in L.iter_log_records(data,stats) if t in (L.LOG_FULL,L.LOG_LAST)]
vedits=[v for v in vedits if v is not None]
print("edits:", len(vedits))
# accumulate
files={}; deleted=set()
for v in vedits:
    for n,m in v['files'].items(): files[n]=m
    for d in v['deleted']: files.pop(d,None); deleted.add(d)
print("accumulated active:", sorted(files))
print("deleted:", sorted(deleted))
# on-disk ldb numbers
ldbnums = sorted(int(os.path.basename(f).split('.')[0]) for f in glob.glob(DB+'/*.ldb'))
print("on-disk ldb numbers:", ldbnums)
# do the on-disk ldb numbers appear in any edit's files or deleted?
alladded=set(); alldel=set()
for v in vedits:
    alladded |= set(v['files'].keys()); alldel |= set(v['deleted'])
print("on-disk ldb present in manifest files:", [n for n in ldbnums if n in alladded])
print("on-disk ldb present in manifest deleted:", [n for n in ldbnums if n in alldel])
print("log_number edits:", sorted(set(v['log_number'] for v in vedits if v['log_number']))[-5:])
print("next_file edits:", sorted(set(v['next_file_number'] for v in vedits if v['next_file_number']))[-5:])
