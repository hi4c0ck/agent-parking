import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path

DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def cram_valid_slices(raw, off, size):
    """All s in 0..4 where cramjam decodes to a valid block."""
    out = []
    for s in range(5):
        if size - s <= 0: continue
        d = raw[off+s:off+size]
        tr = raw[off+size:off+size+5]
        c = tr[0]
        if c not in (0, 1): continue
        try: p = bytes(cramjam.snappy.decompress_raw(d)) if c == 1 else d
        except Exception: continue
        if L._parse_block(p) is not None:
            out.append((s, d, p))
    return out

total = 0
pure_ok_on_some = 0     # pure==cramjam on >=1 cramjam-valid slice (pure decoder OK on valid data)
pure_bug_on_all = 0     # pure!=cramjam on ALL cramjam-valid slices (pure decoder bug on valid data)
samples = []
for f in sorted(DB.glob('*.ldb')):
    raw = f.read_bytes()
    if len(raw) < 48: continue
    footer = raw[-48:]
    if int.from_bytes(footer[-8:], 'little') != L.LEVELDB_MAGIC: continue
    body = footer[:-8]; i = 0; mi, i = L._read_block_handle(body, i); idx, i = L._read_block_handle(body, i)
    for _s, idx_d, idx_p in cram_valid_slices(raw, idx[0], idx[1]):
        for _k, val in L._decode_block_entries(idx_p):
            try: h, _ = L._read_block_handle(val, 0)
            except Exception: continue
            valids = cram_valid_slices(raw, h[0], h[1])
            if not valids: continue
            total += 1
            # does pure match cramjam on ANY valid slice?
            matched = False
            for s, d, p in valids:
                try:
                    if L._snappy_raw_decompress(d) == p:
                        matched = True; break
                except Exception:
                    pass
            if matched:
                pure_ok_on_some += 1
            else:
                pure_bug_on_all += 1
                if len(samples) < 12:
                    # show the valid slices and pure vs cramjam on the smallest
                    desc = []
                    for s, d, p in valids[:3]:
                        try:
                            pp = L._snappy_raw_decompress(d)
                            desc.append(f"s={s}: cram={len(p)} pure={len(pp)} {'EQ' if pp==p else 'DIFF'}")
                        except Exception as e:
                            desc.append(f"s={s}: cram={len(p)} pure=EXC({type(e).__name__})")
                    samples.append((f.name, h[0], h[1], "; ".join(desc)))
print(f"data blocks tested: {total}")
print(f"pure==cramjam on >=1 valid slice (pure decoder OK on valid data): {pure_ok_on_some}")
print(f"pure!=cramjam on ALL valid slices (pure decoder BUG on valid data): {pure_bug_on_all}")
for s in samples: print("  ", s)