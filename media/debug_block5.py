import sys, glob
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
raw = open(f,'rb').read()
footer = raw[-48:]; body = footer[:-8]
i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
off, sz = idx

def decode_block(data, label):
    data = bytes(data)
    nr = int.from_bytes(data[-4:],'little')
    ras = len(data)-4-nr*4
    if not (0 <= ras < len(data)):
        print(label,'bad nr/ras', nr, ras); return
    restarts=[int.from_bytes(data[ras+4*k:ras+4*k+4],'little') for k in range(nr)]
    ok = (restarts and restarts[0]==0)
    print(f'{label}: len={len(data)} num_restarts={nr} restarts0={restarts[0] if restarts else None} restarts[1:4]={restarts[1:4]} restarts_ok={ok}')
    # decode entries
    pos=0; key=b''; ri=0; shown=0; keys=[]
    while pos < ras and shown<5:
        if ri < len(restarts) and pos==restarts[ri]: key=b''; ri+=1
        shared,pos=L.read_varint32(data,pos); non_shared,pos=L.read_varint32(data,pos); val_len,pos=L.read_varint32(data,pos)
        suffix=data[pos:pos+non_shared]; pos+=non_shared
        value=data[pos:pos+val_len]; pos+=val_len
        key=key[:shared]+suffix
        keys.append((key[-24:], value[:16].hex()))
        shown+=1
    for kt, vh in keys:
        print('   key_tail=', kt, 'val_head=', vh)

# candidate A: 211 compressed (trailer after at 211)
d = bytes(L.snappy_decompress(raw[off:off+sz]))
print('decompressed 211 ->', len(d))
decode_block(d, 'A-decompress211')
