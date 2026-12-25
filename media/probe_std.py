import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
# does pure-python snappy exist / work?
print("has cramjam:", end=' ')
try:
    import cramjam; print("yes")
except ImportError: print("no")
# test pure-python snappy on the known index block (211 compressed -> 281)
import glob
f = sorted(glob.glob(DB+'/*.ldb'))[0]
raw = open(f,'rb').read()
# find a snappy block: reuse footer index handle
from pathlib import Path
body = raw[-48:-8]
i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
off,size = idx
comp = raw[off+size] if off+size < len(raw) else None
data = raw[off:off+size]
print("index block offset",off,"size",size,"trailer_comp",comp)
# pure-python decompress (force by calling internal)
try:
    out = L._snappy_raw_decompress(data)
    print("pure-python snappy ->", len(out), "bytes (expect 281)")
except Exception as e:
    print("pure-python snappy FAILED:", e)
# full read_db_records stats in this (stdlib) env
resolved, stats = L.read_db_records(Path(DB))
print("\nread_db_records: resolved=", len(resolved), "sstables_read=", stats.get("sstables_read"), "data_blocks=", stats.get("data_blocks"), "decompress_fail=", stats.get("blocks_decompress_fail"), "crc_fail=", stats.get("blocks_crc_fail"), "wal_entries=", stats.get("wal_entries"))
