import sys, random
sys.path.insert(0, 'backend/dashboard'); sys.path.insert(0, 'tools')
import leveldb_reader as L
import cramjam
from pathlib import Path

# 1) which cramjam compress API round-trips with bytes?
def rt(fn_c, fn_d, x):
    try: return fn_d(fn_c(x)) == x
    except Exception: return None
print("compress/decompress (with length?) roundtrip:", rt(cramjam.snappy.compress, cramjam.snappy.decompress, b"hello world"*100))
print("compress_raw/decompress_raw roundtrip:", rt(cramjam.snappy.compress_raw, cramjam.snappy.decompress_raw, b"hello world"*100))
print("compress_raw roundtrip bytes-wrapped:", rt(cramjam.snappy.compress_raw, cramjam.snappy.decompress_raw, b"x"*5000))

# 2) per-block silent mismatch: force pure via wrapper, compare to cramjam per block
DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'
mismatches = []
orig = L.snappy_decompress
def wrapper(data):
    data = bytes(data)
    try: c = bytes(cramjam.snappy.decompress_raw(data))
    except Exception: c = None
    p = L._snappy_raw_decompress(data)
    if c is not None and p != c:
        mismatches.append((data, c, p))
    return p
L.snappy_decompress = wrapper
res, stats = L.read_db_records(DB)
L.snappy_decompress = orig
print(f"silent per-block mismatches: {len(mismatches)}  (pure decompress_fail={stats.get('blocks_decompress_fail')})")

# 3) analyze first mismatch: find the pure token that diverges from cramjam output
def analyze(data, cram_payload, pure_payload):
    # replay pure tokens, build pure output, find first divergence from cram_payload
    i = 0; n = len(data); out = bytearray(); ti = 0
    while i < n:
        start_in = i
        tag = data[i]; i += 1; t = tag & 3
        if t == 0:
            ln = (tag >> 2) & 0x3F
            if ln < 60: length = ln + 1
            else:
                extra = ln - 59; length = int.from_bytes(data[i:i+extra], 'little') + 1; i += extra
            out += data[i:i+length]; i += length
            tok = f"LIT len={length}"
        else:
            if t == 1: length = ((tag >> 2) & 7) + 4; offset = ((tag >> 5) & 7) << 8 | data[i]; i += 1
            elif t == 2: length = ((tag >> 2) & 0x3F) + 1; offset = int.from_bytes(data[i:i+2], 'little'); i += 2
            else: length = ((tag >> 2) & 0x3F) + 1; offset = int.from_bytes(data[i:i+4], 'little'); i += 4
            tok = f"COPY{t} len={length} offset={offset}"
            start = len(out) - offset
            for k in range(length): out.append(out[start+k])
        # compare so far
        m = min(len(out), len(cram_payload))
        if out[:m] != cram_payload[:m]:
            for j in range(m):
                if out[j] != cram_payload[j]:
                    print(f"  DIVERGE at out byte {j}: pure={out[j]:#04x} cram={cram_payload[j]:#04x}")
                    print(f"  token ti={ti} {tok}  (in_pos={start_in}, out_before={len(out)-length if t==0 else 'n/a'})")
                    # show cramjam token at this output position is hard; just report
                    return
        ti += 1
    print(f"  prefix matched but length differs: pure={len(out)} cram={len(cram_payload)}")

if mismatches:
    data, c, p = mismatches[0]
    print(f"first mismatch: comp_len={len(data)} cram_out={len(c)} pure_out={len(p)}")
    analyze(data, c, p)
    # also check if pure output is a prefix/suffix issue
    print("  pure startswith cram?", p[:len(c)]==c if len(p)>=len(c) else "pure shorter")
PY