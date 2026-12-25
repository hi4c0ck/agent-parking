import glob, re
import cramjam

streams = []
for path in sorted(glob.glob(r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb/*.log')):
    streams.append(open(path, 'rb').read())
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
        streams.append(b)
        off += blen

blob = b'\x00'.join(streams)
print('blob:', len(blob))

img_re = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*'
    rb'"((?:data:image/[^"]{8,}|[A-Za-z]:\\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"'
)
ms = list(img_re.finditer(blob))
print('img matches:', len(ms))
for m in ms[:5]:
    print('  name:', m.group(2), 'image head:', m.group(3)[:50])

# locate a data-URL and dump surrounding bytes
idx = blob.find(b'data:image/png;base64,')
print('first b64 at:', idx)
print(repr(blob[idx - 300:idx + 80]))
