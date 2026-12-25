import sys, glob, os
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
print('file:', os.path.basename(f), os.path.getsize(f))
raw = open(f,'rb').read()
footer = raw[-48:]
print('magic ok:', int.from_bytes(footer[-8:],'little') == L.LEVELDB_MAGIC)
print('footer hex:', footer.hex())
body = footer[:-8]
# try parsing handles from body
i=0
try:
    mi, i = L._read_block_handle(body, i); print('metaindex handle:', mi, 'after i=', i)
    idx, i = L._read_block_handle(body, i); print('index handle:', idx, 'after i=', i, 'bodylen=', len(body))
except Exception as e:
    print('handle parse err:', e)
# try reading index block at various offsets
for label, (off, sz) in (('parsed', idx if 'idx' in dir() else (0,0)),):
    if sz <= 0: continue
    entries, st = L._read_table_block(f, off, sz)
    print(label, 'index read entries:', None if entries is None else 'iter', st)
    if entries is not None:
        cnt=0
        for k,v in entries:
            print('  idx entry key tail:', repr(k[-20:]), 'val hex:', v[:20].hex())
            cnt+=1
            if cnt>=3: break
        print('  idx entries (first 3 shown)')
