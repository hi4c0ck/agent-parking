import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path
DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def canonical(data):
    out = bytearray(); i=0; n=len(data)
    while i<n:
        tag=data[i]; i+=1; t=tag&3
        if t==0:
            ln=(tag>>2)&0x3F
            if ln<60: length=ln+1
            else:
                extra=ln-59; length=int.from_bytes(data[i:i+extra],'little')+1; i+=extra
            out+=data[i:i+length]; i+=length
        else:
            if t==1: length=((tag>>2)&7)+4; offset=((tag>>5)&7)<<8|data[i]; i+=1
            elif t==2: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+2],'little'); i+=2
            else: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+4],'little'); i+=4
            start=len(out)-offset
            for k in range(length): out.append(out[start+k])
    return bytes(out)

def rb(raw, off, size):
    for s in range(5):
        if size-s<=0: continue
        d=raw[off+s:off+size]; tr=raw[off+size:off+size+5]; c=tr[0]
        if c not in (0,1): continue
        try: p=bytes(cramjam.snappy.decompress_raw(d)) if c==1 else d
        except: continue
        if L._parse_block(p) is not None: return d,p
    return None,None

total=0; canon_mismatch=0; reader_mismatch=0; ex=[]
for f in sorted(DB.glob('*.ldb')):
    raw=f.read_bytes(); footer=raw[-48:]; body=footer[:-8]
    i=0; mi,i=L._read_block_handle(body,i); idx,i=L._read_block_handle(body,i)
    ip,_=rb(raw,idx[0],idx[1])
    if ip is None: continue
    for _k,val in L._decode_block_entries(ip):
        try: h,_=L._read_block_handle(val,0)
        except: continue
        d,p=rb(raw,h[0],h[1])
        if d is None: continue
        total+=1
        c=canonical(d)
        if c!=p:
            canon_mismatch+=1
            if len(ex)<5: ex.append(('CANON',f.name,h[0],h[1],len(p),len(c)))
        r=L._snappy_raw_decompress(d)
        if r!=p:
            reader_mismatch+=1
print(f"blocks: {total}")
print(f"in-probe canonical vs cramjam MISMATCH: {canon_mismatch}")
print(f"reader current (_snappy_raw_decompress) vs cramjam MISMATCH: {reader_mismatch}")
for e in ex: print("  ", e)
