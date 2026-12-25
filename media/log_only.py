import glob, os, re

LDB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
for f in sorted(glob.glob(LDB + '/*.log')):
    print(os.path.basename(f), os.path.getsize(f))

# scan ONLY .log files (uncompressed — what a stdlib-only runtime can read)
log_blob = b''
for path in sorted(glob.glob(LDB + '/*.log')):
    log_blob += open(path, 'rb').read()
print('log-only bytes:', len(log_blob))

img_re = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{[^}]{0,220}?"image"\s*:\s*'
    rb'"((?:data:image/[^"]{8,}|[A-Za-z]:\\[^"]{8,}|file://[^"]{8,}|https?://[^"]{8,}))"'
)
idx_re = re.compile(
    rb'"(local::)?([a-z0-9][a-z0-9_-]{0,40})"\s*:\s*\{\s*"index"\s*:\s*(\d{1,3})'
)
customs = {}
for m in img_re.finditer(log_blob):
    n = m.group(2).decode('ascii', 'replace')
    v = m.group(3)
    customs[n] = 'data-URL len=%d' % len(v) if v.startswith(b'data:image') else v[:80]
sheets = {}
for m in idx_re.finditer(log_blob):
    n = m.group(2).decode('ascii', 'replace')
    i = int(m.group(3))
    if 0 <= i <= 255:
        sheets[n] = i
print('log-only customs:', customs)
print('log-only sheets:', sheets)

# and .ldb-only (needs snappy — simulate: count b64 hits in ldb raw? compressed, so skip)
print('log size total:', len(log_blob))
