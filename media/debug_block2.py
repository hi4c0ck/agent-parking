import sys, glob
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L

DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
f = sorted(glob.glob(DB + '/*.ldb'))[0]
raw = open(f,'rb').read()
footer = raw[-48:]; body = footer[:-8]
i=0; mi,i = L._read_block_handle(body,i); idx,i = L._read_block_handle(body,i)
off, sz = idx
print('index handle offset,size:', off, sz)
# bytes right after the 211-byte region (possible separate 5-byte trailer)
print('bytes after 211 region:', raw[off+sz:off+sz+8].hex())
# Try A: full sz bytes, num_restarts from last 4 (no trailer strip)
blockA = raw[off:off+sz]
nrA = int.from_bytes(blockA[-4:],'little')
print('--- treat full 211 as block (no trailer): num_restarts=', nrA)
# Try B: strip 5 trailer
blockB = raw[off:off+sz-5]
nrB = int.from_bytes(blockB[-4:],'little')
print('--- strip 5 trailer: num_restarts=', nrB)

def decode(block, label):
    nr = int.from_bytes(block[-4:],'little')
    ras = len(block)-4-nr*4
    if ras < 0: print(label,'bad ras',ras); return
    restarts=[int.from_bytes(block[ras+4*k:ras+4*k+4],'little') for k in range(nr)]
    print(label, 'num_restarts=',nr,'first restarts=',restarts[:6])
    pos=0; key=b''; ri=0; shown=0
    while pos < ras and shown < 4:
        if ri < len(restarts) and pos == restarts[ri]:
            key=b''; ri+=1
        shared,pos = L.read_varint32(block,pos)
        non_shared,pos = L.read_varint32(block,pos)
        val_len,pos = L.read_varint32(block,pos)
        suffix = block[pos:pos+non_shared]; pos+=non_shared
        value = block[pos:pos+val_len]; pos+=val_len
        key = key[:shared]+suffix
        print(f'  {label} entry key_tail={key[-24:]!r} val_len={val_len} val_head={value[:16].hex()}')
        shown+=1

decode(blockA, 'A-full211')
decode(blockB, 'B-strip5')
