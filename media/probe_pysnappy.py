import sys, glob, os
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path
DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def pure_decompress(data):
    return L._snappy_raw_decompress(data)

def find_valid_block(raw, off, size):
    # find (s, trailer) where cramjam decompress of raw[s:size] gives a valid block
    for s in range(0, 5):
        if size - s <= 0: continue
        data = raw[s:size]
        if off+size+5 > len(raw): continue
        trailer = raw[size:size+5]
        comp = trailer[0]
        if comp not in (0,1): continue
        try:
            payload = bytes(cramjam.snappy.decompress_raw(data)) if comp==1 else data
        except Exception:
            continue
        if L._parse_block(payload) is not None:
            return s, comp, data, payload, trailer
    return None

total=0; py_fail=0; py_mismatch=0; examples=[]
for f in sorted(DB.glob('*.ldb')):
    raw = f.read_bytes()
    footer = raw[-48:]; body = footer[:-8]
    i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
    idx_entries, _ = L._read_table_block(f, idx[0], idx[1])  # index (cramjam via reader? reader uses pure... use cramjam directly)
    # read index with cramjam to get data handles reliably
    # re-read index block with cramjam:
    def read_block_cramjam(off, size):
        for s in range(0,5):
            if size-s<=0: continue
            data = raw[s:size] if False else raw[off+s:off+size]
            trailer = raw[off+size:off+size+5]
            comp = trailer[0]
            if comp not in (0,1): continue
            try:
                payload = bytes(cramjam.snappy.decompress_raw(data)) if comp==1 else data
            except Exception: continue
            if L._parse_block(payload) is not None:
                return s, comp, data, payload, trailer
        return None
    # index block
    rb = read_block_cramjam(idx[0], idx[1])
    if not rb: continue
    _,_,_,ipayload,_ = rb
    # parse index entries -> data handles
    # _parse_block returns (internal_key, value) where value is the handle bytes
    for _k, val in L._decode_block_entries(ipayload):
        try:
            handle,_ = L._read_block_handle(val,0)
        except: continue
        off,size = handle
        rb2 = read_block_cramjam(off, size)
        if not rb2: continue
        s, comp, data, payload, trailer = rb2
        total += 1
        try:
            py = pure_decompress(data)
        except Exception as e:
            py_fail += 1
            if len(examples)<3: examples.append((f.name, off, size, 'EXC '+str(e)))
            continue
        if py != payload:
            py_mismatch += 1
            if len(examples)<6: examples.append((f.name, off, size, 'MISMATCH cramjam=%d py=%d'%(len(payload),len(py))))
print(f"data blocks tested: {total}")
print(f"pure-python EXC/decode-fail: {py_fail}")
print(f"pure-python MISMATCH vs cramjam: {py_mismatch}")
for e in examples: print("  ", e)
