import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
import cramjam
from pathlib import Path

DB = Path.home()/'AppData/Roaming/Hermes/Local Storage/leveldb'

def cram_block(raw, off, size):
    """Find the correct (s, compressed, payload) via cramjam validity."""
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

def reader_pick(raw, off, size):
    """Simulate the reader's _read_table_block: first s/trailer where pure+payload parses."""
    for s in range(5):
        if size - s <= 0: continue
        d = raw[off+s:off+size]
        tr = raw[off+size:off+size+5]
        c = tr[0]
        if c not in (0, 1): continue
        try: p = L._snappy_raw_decompress(d)
        except Exception: continue
        if L._parse_block(p) is not None:
            return s, d, p
    return None, None, None

decoder_bug = 0      # pure on the CORRECT cramjam slice != cramjam
selection_bug = 0    # reader picks an s != correct s
samples = []
total = 0
for f in sorted(DB.glob('*.ldb')):
    raw = f.read_bytes()
    if len(raw) < 48: continue
    footer = raw[-48:]
    if int.from_bytes(footer[-8:], 'little') != L.LEVELDB_MAGIC: continue
    body = footer[:-8]; i = 0; mi, i = L._read_block_handle(body, i); idx, i = L._read_block_handle(body, i)
    _, idx_d, idx_p = cram_block(raw, idx[0], idx[1])
    if idx_d is None: continue
    for _k, val in L._decode_block_entries(idx_p):
        try: h, _ = L._read_block_handle(val, 0)
        except Exception: continue
        s_c, d_c, p_c = cram_block(raw, h[0], h[1])
        if d_c is None: continue
        total += 1
        # decoder correctness: pure on the CORRECT slice vs cramjam
        try: p_pure_correct = L._snappy_raw_decompress(d_c)
        except Exception: p_pure_correct = None
        if p_pure_correct != p_c:
            decoder_bug += 1
            if len(samples) < 5:
                samples.append(('DECODER', f.name, h[0], h[1], len(p_c), None if p_pure_correct is None else len(p_pure_correct)))
        # selection: what s does the reader pick?
        s_r, d_r, p_r = reader_pick(raw, h[0], h[1])
        if s_r != s_c:
            selection_bug += 1
            if len(samples) < 10:
                samples.append(('SELECT', f.name, h[0], h[1], f"correct_s={s_c} reader_s={s_r}", None))

print(f"data blocks tested: {total}")
print(f"DECODER bugs (pure on correct slice != cramjam): {decoder_bug}")
print(f"SELECTION bugs (reader picks s != correct s): {selection_bug}")
for s in samples: print("  ", s)