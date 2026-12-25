import sys, glob, os
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
raw = open(f,'rb').read()
footer = raw[-48:]
body = footer[:-8]
i=0
mi, i = L._read_block_handle(body, i)
idx, i = L._read_block_handle(body, i)
off, sz = idx
raw_block = open(f,'rb').read()[off:off+sz]
print('index block raw size:', sz, 'trailer:', raw_block[-5:].hex())
payload = raw_block[:-5]
print('payload len:', len(payload))
num_restarts = int.from_bytes(payload[-4:],'little')
print('num_restarts:', num_restarts)
ras = len(payload)-4-num_restarts*4
print('restart_array_start:', ras)
restarts = [int.from_bytes(payload[ras+4*k:ras+4*k+4],'little') for k in range(num_restarts)]
print('restarts:', restarts[:10])
# manually decode first few entries
pos=0; key=b''; ri=0
import leveldb_reader as L2
for step in range(6):
    if pos >= ras: 
        print('reached end of entries at pos', pos); break
    if ri < len(restarts) and pos == restarts[ri]:
        key=b''; ri+=1
    shared,pos = L2.read_varint32(payload,pos)
    non_shared,pos = L2.read_varint32(payload,pos)
    val_len,pos = L2.read_varint32(payload,pos)
    suffix = payload[pos:pos+non_shared]; pos+=non_shared
    value = payload[pos:pos+val_len]; pos+=val_len
    key = key[:shared]+suffix
    print(f'entry {step}: key={key!r} val_len={val_len} val_head={value[:16].hex()} pos={pos} ri={ri}')
