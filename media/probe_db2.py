import sys, json, re
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
resolved, stats = L.read_db_records(DB)
print('STATS:', json.dumps(stats, default=str))
print('resolved keys:', len(resolved))

IDX = re.compile(rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})')
IMG = re.compile(rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*"((?:data:image/[^"]{8,}|[A-Za-z]:\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"')

sheets, customs = {}, {}
avatar_keys = [k for k in resolved if any(n in k for n in (b'gentAvatar', b'bot-meta', b'artwork'))]
print('avatar-ish keys:', len(avatar_keys))
for k in avatar_keys:
    value, seq, typ = resolved[k]
    name_tail = k[-60:]
    print(f'\nKEY tail={name_tail!r} seq={seq} type={typ} val_len={len(value) if value else 0}')
    if not value: continue
    for m in IDX.finditer(value):
        idx = int(m.group(3))
        if 0 <= idx <= 255:
            sheets[m.group(2).decode('ascii','replace')] = idx
    for m in IMG.finditer(value):
        customs[m.group(2).decode('ascii','replace')] = ('data' if m.group(3).startswith(b'data:') else 'path'), len(m.group(3))

print('\n=== SHEET indices recovered from logical records ===')
print(json.dumps(sheets, indent=1))
print('=== CUSTOM images recovered ===')
print(json.dumps({k: v for k, v in customs.items()}, indent=1, default=str))
