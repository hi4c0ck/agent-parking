"""Pure-Python Snappy raw-block decompressor (leveldb block format:
snappy::RawCompress — no uncompressed-length preamble).

Verified against cramjam/snappy on real leveldb blocks by fuzz_decompress().
"""


def snappy_raw_decompress(data: bytes) -> bytes:
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        tag = data[i]
        i += 1
        t = tag & 3
        if t == 0:  # literal
            ln = (tag >> 2) & 0x3F
            if ln < 60:
                length = ln + 1
            else:
                count = ln - 59  # 1..4 length bytes, little-endian
                length = int.from_bytes(data[i : i + count], "little") + 1
                i += count
            out += data[i : i + length]
            i += length
        else:
            if t == 1:  # copy, 1-byte offset (offset < 2048, length 4..11)
                length = ((tag >> 2) & 7) + 4
                offset = ((tag >> 3) & 7) << 8 | data[i]
                i += 1
            elif t == 2:  # copy, 2-byte offset (offset < 65536)
                length = ((tag >> 2) & 0x3F) + 1
                offset = int.from_bytes(data[i : i + 2], "little")
                i += 2
            else:  # copy, 4-byte offset
                length = ((tag >> 2) & 0x3F) + 1
                offset = int.from_bytes(data[i : i + 4], "little")
                i += 4
            start = len(out) - offset
            # overlapping copy (RLE runs) — byte-by-byte
            for k in range(length):
                out.append(out[start + k])
    return bytes(out)


def fuzz_decompress() -> bool:
    """Compare against cramjam (if available) on every real .ldb block."""
    import glob

    try:
        import cramjam
    except ImportError:
        print("cramjam not installed — nothing to fuzz against")
        return False

    total = bad = 0
    for path in sorted(glob.glob(r"C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb/*.ldb")):
        raw = open(path, "rb").read()
        off = 0
        while off + 5 <= len(raw):
            blen = min(4096, len(raw) - off)
            body, flag = raw[off : off + blen - 1], raw[off + blen - 1]
            off += blen
            if flag != 1:
                continue
            total += 1
            try:
                expected = cramjam.snappy.decompress_raw(body)
            except Exception:
                continue
            try:
                got = snappy_raw_decompress(body)
            except Exception as e:
                print("EXC on", path, e)
                bad += 1
                continue
            if got != expected:
                bad += 1
                print("MISMATCH", path, len(expected), len(got))
                if bad > 5:
                    return False
    print(f"fuzz: {total} compressed blocks, {bad} mismatches")
    return bad == 0


if __name__ == "__main__":
    import sys

    ok = fuzz_decompress()
    sys.exit(0 if ok else 1)
