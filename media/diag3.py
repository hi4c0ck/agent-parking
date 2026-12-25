import sys, traceback
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path

DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def cram_block(raw, off, size):
    for s in range(5):
        if size - s <= 0: continue
        d = raw[off+s:off+size]
        tr = raw[off+size:off+size+5]
        c = tr[0]
        if c not in (0, 1): continue
        try: p = bytes(cramjam.snappy.decompress_raw(d)) if c == 1 else d
        except Exception: continue
        if L._parse_block(p) is not None:
            return s, d, p
    return None, None, None

def first_diverging_token(data, cram_payload):
    """Replay pure tokens; find first output byte where pure diverges from cram."""
    i=0; n=len(data); out=bytearray(); ti=0
    while i<n:
        start_in=i; tag=data[i]; i+=1; t=tag&3
        if t==0:
            ln=(tag>>2)&0x3F
            if ln<60: length=ln+1
            else:
                extra=ln-59; length=int.from_bytes(data[i:i+extra],'little')+1; i+=extra
            out+=data[i:i+length]; i+=length
            tok=f"LIT len={length}"
        else:
            if t==1: length=((tag>>2)&7)+4; offset=((tag>>5)&7)<<8|data[i]; i+=1
            elif t==2: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+2],'little'); i+=2
            else: length=((tag>>2)&0x3F)+1; offset=int.from_bytes(data[i:i+4],'little'); i+=4
            tok=f"COPY{t} len={length} offset={offset}"
            start=len(out)-offset
            if start<0:
                print(f"    NEGATIVE OFFSET at token ti={ti}: {tok} (out_before={len(out)})"); return
            for k in range(length): out.append(out[start+k])
        m=min(len(out),len(cram_payload))
        if out[:m]!=cram_payload[:m]:
            for j in range(m):
                if out[j]!=cram_payload[j]:
                    print(f"    DIVERGE at out[{j}]: pure={out[j]:#04x} cram={cram_payload[j]:#04x}")
                    print(f"    token ti={ti} {tok} in_pos={start_in} out_before={len(out)-length if t==0 else 'n/a'}")
                    return
            return
        ti+=1
    if len(out)!=len(cram_payload):
        print(f"    length-only diff: pure={len(out)} cram={len(cram_payload)} (prefix matched)")

# test the specific block diag2 flagged: 000005.ldb off=0 size=2528 (correct s=0)
f = DB/'000005.ldb'
raw = f.read_bytes()
s, d, p = cram_block(raw, 0, 2528)
print(f"block 000005 off=0 size=2528: correct_s={s} comp_len={len(d)} cram_out_len={len(p)}")
print("  data first 16 bytes:", d[:16].hex())
try:
    pp = L._snappy_raw_decompress(d)
    print("  pure OK len:", len(pp))
    first_diverging_token(d, p)
except Exception as e:
    print("  PURE RAISED:", type(e).__name__, e)
    tb = traceback.format_exc().splitlines()
    print("  traceback last frames:", [x for x in tb[-6:]])