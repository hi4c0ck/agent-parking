import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path
DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def tokens(data):
    """Yield (idx, t, length, offset, in_pos) decoding with the CURRENT pure-python logic (>>5)."""
    i=0; n=len(data); out=bytearray(); ti=0
    while i<n:
        start_in=i
        tag=data[i]; i+=1; t=tag&3
        if t==0:
            ln=(tag>>2)&0x3F
            if ln<60: length=ln+1
            else:
                c=ln-59; length=int.from_bytes(data[i:i+c],'little')+1; i+=c
            out+=data[i:i+length]; i+=length
            yield (ti, 'LIT', length, None, start_in, len(out)); ti+=1
        else:
            if t==1: length=((tag>>2)&7)+4; offset=((tag>>5)&7)<<8|data[i]; i+=1
            elif t==2: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+2],'little'); i+=2
            else: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+4],'little'); i+=4
            yield (ti, f'COPY{t}', length, offset, start_in, len(out)); ti+=1
            start=len(out)-offset
            for k in range(length): out.append(out[start+k])
    yield (ti, 'END', None, None, i, len(out))

# pick a mismatch block
data = None; target = None
for f in sorted(DB.glob('*.ldb')):
    raw=f.read_bytes(); footer=raw[-48:]; body=footer[:-8]
    i=0; mi,i=L._read_block_handle(body,i); idx,i=L._read_block_handle(body,i)
    def rb(off,size):
        for s in range(5):
            if size-s<=0: continue
            d=raw[off+s:off+size]; tr=raw[off+size:off+size+5]; c=tr[0]
            if c not in (0,1): continue
            try: p=bytes(cramjam.snappy.decompress_raw(d)) if c==1 else d
            except: continue
            if L._parse_block(p) is not None: return d,p
        return None,None
    # index -> data handles
    ip,_=rb(idx[0],idx[1])
    for _k,val in L._decode_block_entries(ip):
        try: h,_=L._read_block_handle(val,0)
        except: continue
        d,p=rb(h[0],h[1])
        if d is None: continue
        try: py=L._snappy_raw_decompress(d)
        except: py=None
        if py is not None and py!=p:
            target=(f.name,h[0],h[1],d,p,py); break
    if target: break

if not target:
    print("no mismatch found in this scan"); sys.exit()
name,off,size,d,payload,py = target
print(f"block {name} off={off} size={size} cramjam={len(payload)} py={len(py) if py else None}")
# find first divergence: replay tokens, track pure-python output, compare to cramjam payload
# decode pure python tokens while building py out, and compare byte-by-byte with payload
i=0; n=len(d); out=bytearray(); ti=0
diverged=None
while i<n:
    start_in=i; tag=d[i]; i+=1; t=tag&3
    if t==0:
        ln=(tag>>2)&0x3F
        if ln<60: length=ln+1
        else:
            c=ln-59; length=int.from_bytes(d[i:i+c],'little')+1; i+=c
        out+=d[i:i+length]; i+=length
        # check divergence in this literal
        seg=d[start_in+1:i]  # not exact; check appended
    else:
        if t==1: length=((tag>>2)&7)+4; offset=((tag>>5)&7)<<8|data_i if False else ((tag>>5)&7)<<8|d[i]; i+=1
        elif t==2: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(d[i:i+2],'little'); i+=2
        else: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(d[i:i+4],'little'); i+=4
        start=len(out)-offset
        for k in range(length): out.append(out[start+k])
    # compare out to payload up to len(out)
    m=min(len(out), len(payload))
    if out[:m] != payload[:m]:
        # find first diff byte
        for j in range(m):
            if out[j]!=payload[j]:
                print(f"DIVERGE at output byte {j}: py={out[j]:#x} cramjam={payload[j]:#x}")
                print(f"  token ti={ti} type={'LIT' if t==0 else f'COPY{t}'} len={length} offset={offset} in_pos={start_in} out_before={len(out)-length if t==0 else ''}")
                break
        break
    ti+=1
else:
    print("no byte divergence found in tokens (length-only diff?)")
