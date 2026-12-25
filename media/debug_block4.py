import sys, glob
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
raw = open(f,'rb').read()
footer = raw[-48:]; body = footer[:-8]
i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
off, sz = idx
print('off,size:', off, sz, ' trailer after:', raw[off+sz:off+sz+5].hex())

def try_decode(data, label):
    nr = int.from_bytes(data[-4:],'little')
    ras = len(data)-4-nr*4
    if not (0 <= ras < len(data)):
        print(label,'bad ras/nr', nr, ras); return
    restarts=[int.from_bytes(data[ras+4*k:ras+4*k+4],'little') for k in range(nr)]
    print(f'{label}: len={len(data)} num_restarts={nr} restarts[0:4]={restarts[:4]}')
    if restarts and restarts[0]!=0:
        print('   (restart0 != 0)'); 
    # decode first entry
    pos=0; key=b''; ri=0; shown=0
    while pos < ras and shown<3:
        if ri < len(restarts) and pos==restarts[ri]: key=b''; ri+=1
        shared,pos=L.read_varint32(data,pos); non_shared,pos=L.read_varint32(data,pos); val_len,pos=L.read_varint32(data,pos)
        suffix=data[pos:pos+non_shared]; pos+=non_shared
        value=data[pos:pos+val_len]; pos+=val_len
        key=key[:shared]+suffix
        print(f'   entry key_tail={key[-20:]!r} val_len={val_len} val_head={value[:12].hex()}')
        shown+=1

# candidate 1: 211 compressed, decompress
try:
    d1 = L.snappy_decompress(raw[off:off+sz])
    print('decompressed 211 ->', len(d1))
    try_decode(d1, 'A-decompress211')
except Exception as e:
    print('A failed:', e)
# candidate 2: 211 includes 5-byte trailer, decompress first 206
try:
    d2 = L.snappy_decompress(raw[off:off+sz-5])
    print('decompressed 206 ->', len(d2))
    try_decode(d2, 'B-decompress206')
except Exception as e:
    print('B failed:', e)
# candidate 3: 211 uncompressed as-is (no trailer)
try_decode(raw[off:off+sz], 'C-raw211')
