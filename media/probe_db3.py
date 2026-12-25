import sys, json, re
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

# 1) crc32c check value
print('crc32c("123456789") =', hex(L.crc32c(b'123456789')), '(expect 0xe3069283)')

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
resolved, stats = L.read_db_records(DB)
IDX = re.compile(rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})')
IMG = re.compile(rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*"((?:data:image/[^"]{8,}|[A-Za-z]:\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"')

# scan EVERY resolved key for index/image (not just avatar-ish names)
sheets, customs = {}, {}
for k, (value, seq, typ) in resolved.items():
    if not value: continue
    for m in IDX.finditer(value):
        idx = int(m.group(3))
        if 0 <= idx <= 255:
            sheets.setdefault(m.group(2).decode('ascii','replace'), []).append((seq, idx))
    for m in IMG.finditer(value):
        customs.setdefault(m.group(2).decode('ascii','replace'), []).append((seq, 'data' if m.group(3).startswith(b'data:') else 'path', len(m.group(3))))

print('\n=== ALL sheet indices across ALL records (seq, idx) ===')
print(json.dumps(sheets, indent=1))
print('=== ALL customs across ALL records (seq, kind, len) ===')
print(json.dumps(customs, indent=1, default=str))

# dump portalAgentAvatars.v1 value (the 337-byte one)
for k,(value,seq,typ) in resolved.items():
    if b'portalAgentAvatars' in k:
        print('\n=== portalAgentAvatars.v1 value ===')
        print(repr(value[:400]))
