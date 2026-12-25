import sys, random
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path
DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def canonical(data):
    data = bytes(data)  # ensure bytes
    out=bytearray(); i=0; n=len(data)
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

# round-trip with bytes
rt_fail=0; rt_exc=0
for trial in range(300):
    n = random.choice([1,2,3,10,100,1000,5000,20000])
    data = bytes(random.getrandbits(8) for _ in range(n))
    if n>50: data = (data[:50]*((n//50)+1))[:n]
    comp = bytes(cramjam.snappy.compress_raw(data))
    try:
        if canonical(comp) != data: rt_fail+=1
    except Exception as e:
        rt_exc+=1
print(f"round-trip bytes: wrong={rt_fail}/300 exc={rt_exc}/300")

# real block: decode the cramjam-validated data (bytes) with canonical vs cramjam
def rb(raw, off, size):
    for s in range(5):
        if size-s<=0: continue
        d=raw[off+s:off+size]; tr=raw[off+size:off+size+5]; c=tr[0]
        if c not in (0,1): continue
        try: p=bytes(cramjam.snappy.decompress_raw(d)) if c==1 else d
        except: continue
        if L._parse_block(p) is not None: return d,p,s
    return None,None,None
tested=0; fail=0; exc=0; first_exc=None
for f in sorted(DB.glob('*.ldb')):
    raw=f.read_bytes(); footer=raw[-48:]; body=footer[:-8]
    i=0; mi,i=L._read_block_handle(body,i); idx,i=L._read_block_handle(body,i)
    ip,_,_=rb(raw,idx[0],idx[1])
    if ip is None: continue
    for _k,val in L._decode_block_entries(ip):
        try: h,_=L._read_block_handle(val,0)
        except: continue
        d,p,s=rb(raw,h[0],h[1])
        if d is None: continue
        tested+=1
        try:
            c=canonical(d)
            if c!=p:
                fail+=1
                if first_exc is None: first_exc=(f.name,h[0],h[1],len(p),len(c))
        except Exception as e:
            exc+=1
            if first_exc is None: first_exc=(f.name,h[0],h[1],'EXC '+str(e)))
print(f"real blocks: tested={tested} canonical_wrong={fail} exc={exc}")
print("first issue:", first_exc)
