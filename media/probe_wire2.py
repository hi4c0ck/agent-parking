import sys, json
sys.path.insert(0, 'backend/dashboard')
import plugin_api as p
import leveldb_reader as L
print("_LDB_DIR =", p._LDB_DIR, "exists=", p._LDB_DIR.is_dir())
resolved, stats = L.read_db_records(p._LDB_DIR)
print("resolved count =", len(resolved))
# avatar-ish keys present?
av = [k for k in resolved if any(nd in k for nd in (b'gentAvatar', b'bot-meta', b'Avatar', b'artwork'))]
print("avatar-ish keys =", len(av))
for k in av[:6]:
    print("   ", k[-70:], "val_len=", len(resolved[k][0] or b''))
# test the ACTUAL plugin_api regexes on a known value
test_val = resolved[av[0]][0] if av else b''
print("\n_SPEC_INDEX_RE pattern:", p._SPEC_INDEX_RE.pattern[:120])
print("matches on first avatar value:", len(p._SPEC_INDEX_RE.findall(test_val)))
print("_SPEC_IMAGE_RE pattern:", p._SPEC_IMAGE_RE.pattern[:120])
print("image matches on first avatar value:", len(p._SPEC_IMAGE_RE.findall(test_val)))
# try the reader's own extraction on all avatar records
sheets={}; customs={}
for k,(value,seq,typ) in resolved.items():
    if typ!=1 or not value: continue
    if any(nd in k for nd in (b'gentAvatar', b'bot-meta', b'Avatar', b'artwork')):
        for m in p._SPEC_INDEX_RE.finditer(value):
            idx=int(m.group(3))
            if 0<=idx<=255: sheets[m.group(2).decode('ascii','replace')]=idx
        for m in p._SPEC_IMAGE_RE.finditer(value):
            customs[m.group(2).decode('ascii','replace')]=len(m.group(3))
print("\nsheets via plugin regexes:", sheets)
print("customs via plugin regexes:", customs)
