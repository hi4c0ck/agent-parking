import sys, glob
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
raw = open(f,'rb').read()
footer = raw[-48:]; body = footer[:-8]
i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
off, sz = idx
print('off,size:', off, sz)
blk = raw[off:off+sz+8]
print('block+8 hex:', blk.hex())
print('last 24 of 211:', blk[:sz][-24:].hex())
print('bytes 211..219 (possible trailer):', blk[sz:sz+8].hex())
# try: block data = sz bytes (no trailer inside), trailer = next 5
for label, data, trailer_off in (('sz-no-trail', blk[:sz], None), ('sz+5-strip5', blk[:sz+5], 5)):
    nr = int.from_bytes(data[-4:],'little')
    ras = len(data)-4-nr*4
    print(f'--- {label}: len={len(data)} num_restarts={nr} ras={ras}')
    if 0 <= ras < len(data):
        restarts=[int.from_bytes(data[ras+4*k:ras+4*k+4],'little') for k in range(nr)]
        print('   restarts:', restarts[:8])
