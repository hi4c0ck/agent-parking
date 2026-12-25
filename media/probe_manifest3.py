import sys, glob, os, struct
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
from pathlib import Path
# on-disk sstables
ldb = sorted(os.path.basename(f) for f in glob.glob(DB+'/*.ldb'))
print("on-disk .ldb:", ldb)
# parse ALL manifest edits, collect every file number ever mentioned as files AND deleted
mf = sorted(glob.glob(DB+'/MANIFEST-*'))[-1]
data = open(mf,'rb').read()
stats={}
vedits=[L.parse_version_edit(p) for t,p in L.iter_log_records(data,stats) if t in (L.LOG_FULL,L.LOG_LAST)]
vedits=[v for v in vedits if v is not None]
print("edits:", len(vedits))
allfiles=set(); alldeleted=set()
files_by_edit=[]
for i,v in enumerate(vedits):
    allfiles |= set(v['files'].keys())
    alldeleted |= set(v['deleted'])
    files_by_edit.append((len(v['files']), len(v['deleted'])))
print("distinct file numbers ever ADDED:", sorted(allfiles))
print("distinct file numbers ever DELETED:", sorted(alldeleted))
print("edits with files>0:", sum(1 for f,d in files_by_edit if f>0), "of", len(files_by_edit))
print("first 6 edits (files,deleted):", files_by_edit[:6])
print("last 6 edits (files,deleted):", files_by_edit[-6:])
# what tags does parse_version_edit handle? show a raw early edit parse vs a later one
for idx in [0,1,2,100,len(vedits)//2,len(vedits)-1]:
    print(f"edit {idx}: files={len(vedits[idx]['files'])} deleted={len(vedits[idx]['deleted'])} log={vedits[idx]['log_number']} next={vedits[idx]['next_file_number']} seq={vedits[idx]['last_sequence']}")
