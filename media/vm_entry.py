import glob, re
import cramjam

streams = []
for path in sorted(glob.glob(r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb/*.log')):
    streams.append((path, open(path, 'rb').read()))
for path in sorted(glob.glob(r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb/*.ldb')):
    raw = open(path, 'rb').read()
    off = 0
    while off + 5 <= len(raw):
        blen = min(4096, len(raw) - off)
        body, flag = raw[off:off + blen - 1], raw[off + blen - 1]
        try:
            b = cramjam.snappy.decompress_raw(body) if flag == 1 else body
        except Exception:
            b = body
        streams.append((path, b))
        off += blen

seen = 0
for fname, b in streams:
    for m in re.finditer(rb'local::plugin-studio', b):
        i = m.start()
        pre = b[:i]
        km = list(re.finditer(rb'_file://\x00\x01([a-zA-Z0-9._-]{5,80})', pre))
        key = km[-1].group(1).decode('utf-8', 'replace') if km else '?'
        seg = b[max(0, i - 4000):i + 300]
        vm = re.search(rb'"visionmachine"\s*:\s*(\{[^}]*\})', seg)
        ps = re.search(rb'"local::plugin-studio"\s*:\s*(\{[^}]*\})', seg)
        print(f'KEY={key[:70]}')
        print('  BARE vm entry:', vm.group(1)[:300] if vm else None)
        print('  PS entry head:', ps.group(1)[:250] if ps else None)
        seen += 1
print('occurrences:', seen)
