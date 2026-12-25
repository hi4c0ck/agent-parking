import sys, json
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
resolved, stats = L.read_db_records(DB)
print('STATS:', json.dumps(stats, indent=1, default=str))
print('total resolved keys:', len(resolved))
keys = list(resolved.keys())
print('sample keys (last 30 bytes, repr):')
for k in keys[:5]:
    print('  ', repr(k[-30:]))
print()
# find avatar-ish keys
for label, needle in (('gentAvatar', b'gentAvatar'), ('bot-meta', b'bot-meta'), ('artwork', b'artwork')):
    hits = {k: v for k, v in resolved.items() if needle in k}
    print(f'=== keys containing {label!r}: {len(hits)} ===')
    for k, (value, seq, typ) in list(hits.items())[:6]:
        print('  key tail:', repr(k[-40:]))
        print('    seq=', seq, 'type=', typ, 'value_len=', len(value) if value else 0)
        if value and len(value) < 400:
            print('    value:', value[:300])
        elif value:
            print('    value head:', value[:120])
