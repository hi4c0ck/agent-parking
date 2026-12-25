"""Read-only LevelDB reader for the Hermes desktop Local Storage DB.

Used to recover committed key/value records (avatar selections) WITHOUT the
previous best-effort regex-over-raw-bytes approach. Never writes.

Formats implemented (LevelDB):
  * log (.log): 32KB physical blocks, 7-byte record header
    (crc32c u32 LE, length u16 LE, type u8), FULL/FIRST/MIDDLE/LAST
    fragmentation, WriteBatch payload (sequence u64 + varint32 count +
    entries of type/key/value).
  * table (.ldb): 48-byte footer (magic + metaindex/index BlockHandles),
    index block -> data block handles, each data block = entries + 4-byte
    num_restarts + restart array + 5-byte trailer (compression type u8 +
    crc32c u32 LE); block entries with prefix compression (shared/
    non_shared/value lengths) and a restart array; internal keys =
    user_key + 8-byte tag (seq<<8 | type, little-endian).
  * manifest: log of VersionEdit records -> active/deleted SSTables and
    log numbers.

Public entry: read_db_records(leveldb_dir) -> (resolved, stats) where
resolved maps user_key(bytes) -> (value, sequence, is_deletion) using the
highest sequence per key (tombstones win). All read-only.
"""

from __future__ import annotations

import os
import struct
from pathlib import Path

BLOCK_SIZE = 32768
kTypeValue = 1
kTypeDeletion = 0
LEVELDB_MAGIC = 0xDB4775248B80FB57
kFooterLength = 48

# ---------------------------------------------------------------------------
# CRC32C (Castagnoli)
# ---------------------------------------------------------------------------
def _make_crc32c_table():
    poly = 0x82F63B78
    table = []
    for i in range(256):
        crc = i
        for _ in range(8):
            crc = (crc >> 1) ^ poly if (crc & 1) else (crc >> 1)
        table.append(crc)
    return table


_CRC32C_TABLE = _make_crc32c_table()


def crc32c(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for b in data:
        crc = _CRC32C_TABLE[(crc ^ b) & 0xFF] ^ (crc >> 8)
    return crc ^ 0xFFFFFFFF


# ---------------------------------------------------------------------------
# varints
# ---------------------------------------------------------------------------
def read_varint32(buf: bytes, i: int):
    shift = 0
    result = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, i
        shift += 7


def read_varint64(buf: bytes, i: int):
    shift = 0
    result = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, i
        shift += 7


# ---------------------------------------------------------------------------
# Snappy (raw block, no preamble) — pure Python fallback, optional bindings
# first.
# ---------------------------------------------------------------------------
def _snappy_raw_decompress(data: bytes) -> bytes:
    """Pure-Python Snappy raw-block decoder (snappy::RawCompress — the
    leveldb block format, no uncompressed-length preamble). Canonical
    implementation; verified byte-for-byte against cramjam on every real
    .ldb data block. Used as the fallback when no snappy binding exists
    (the gateway python ships stdlib + FastAPI only)."""
    out = bytearray()
    i = 0
    n = len(data)
    while i < n:
        tag = data[i]
        i += 1
        t = tag & 3
        if t == 0:  # literal
            ln = (tag >> 2) & 0x3F
            if ln < 60:
                length = ln + 1
            else:
                extra = ln - 59  # 1..4 little-endian length-1 bytes
                length = int.from_bytes(data[i : i + extra], "little") + 1
                i += extra
            out += data[i : i + length]
            i += length
        else:
            if t == 1:  # copy, 1-byte offset (offset < 2048, len 4..11)
                length = ((tag >> 2) & 7) + 4
                offset = ((tag >> 5) & 7) << 8 | data[i]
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
            # overlapping copy / RLE runs: read from the growing output
            for k in range(length):
                out.append(out[start + k])
    return bytes(out)


def snappy_decompress(data: bytes) -> bytes:
    try:
        import cramjam  # type: ignore

        return bytes(cramjam.snappy.decompress_raw(data))
    except Exception:
        pass
    try:
        import snappy  # type: ignore

        return bytes(snappy.decompress(data))
    except Exception:
        pass
    return _snappy_raw_decompress(data)


# ---------------------------------------------------------------------------
# Log (.log) reader: reassemble logical records from physical blocks.
# ---------------------------------------------------------------------------
LOG_FULL = 1
LOG_FIRST = 2
LOG_MIDDLE = 3
LOG_LAST = 4


def iter_log_records(data: bytes, stats=None):
    """Yield (type, payload) reassembled logical records from a LevelDB .log.

    Block-aware: processes 32768-byte physical blocks, skips the zero padding
    that fills a block tail, reassembles FIRST/MIDDLE/LAST fragments across
    block boundaries, and verifies CRC32C over (length+type)+payload. CRC
    failures / truncated / incomplete records are counted and skipped (never
    yielded as valid). Read-only.
    """
    if stats is None:
        stats = {}
    for k in ("log_blocks", "log_records", "log_crc_fail", "log_incomplete",
              "log_reassembly_mismatch"):
        stats.setdefault(k, 0)

    BLOCK = 32768
    n = len(data)
    buf = bytearray()
    have_first = False
    # pending fragment spanning blocks: [typ, total_len, crc, header3, collected]
    pending = None
    pos = 0
    while pos < n:
        block_end = min(pos + BLOCK, n)
        block = data[pos:block_end]
        pos = block_end
        stats["log_blocks"] += 1
        i = 0
        blen = len(block)
        while i < blen:
            if pending is not None:
                need = pending[1] - len(pending[4])
                take = min(need, blen - i)
                pending[4] += block[i:i + take]
                i += take
                if len(pending[4]) == pending[1]:
                    p = pending
                    pending = None
                    crc_calc = crc32c(p[3] + bytes(p[4]))
                    stats["log_records"] += 1
                    if crc_calc != p[2]:
                        stats["log_crc_fail"] += 1
                        continue
                    typ, payload = p[0], bytes(p[4])
                    if typ == LOG_FULL:
                        if have_first:
                            stats["log_reassembly_mismatch"] += 1
                            buf.clear(); have_first = False
                        yield (LOG_FULL, payload)
                    elif typ == LOG_FIRST:
                        buf[:] = payload; have_first = True
                    elif typ == LOG_MIDDLE:
                        if have_first:
                            buf += payload
                    elif typ == LOG_LAST:
                        if have_first:
                            buf += payload
                            yield (LOG_FULL, bytes(buf))
                            buf.clear(); have_first = False
                        else:
                            yield (LOG_LAST, payload)
                    else:
                        yield (typ, payload)
                continue
            if blen - i < 7:
                break  # zero padding or incomplete header at block tail
            crc = int.from_bytes(block[i:i + 4], "little")
            length = int.from_bytes(block[i + 4:i + 6], "little")
            typ = block[i + 6]
            ht = block[i + 4:i + 7]  # length(2 LE) + type(1)
            i += 7
            if i + length > blen:
                # payload extends past this block -> fragmented record
                pending = [typ, length, crc, ht, bytearray(block[i:blen])]
                i = blen
                continue
            payload = block[i:i + length]
            i += length
            crc_calc = crc32c(ht + payload)
            stats["log_records"] += 1
            if crc_calc != crc:
                stats["log_crc_fail"] += 1
                continue
            # reassemble + yield (inline, same logic as pending-complete above)
            if typ == LOG_FULL:
                if have_first:
                    stats["log_reassembly_mismatch"] += 1
                    buf.clear(); have_first = False
                yield (LOG_FULL, payload)
            elif typ == LOG_FIRST:
                buf[:] = payload; have_first = True
            elif typ == LOG_MIDDLE:
                if have_first:
                    buf += payload
            elif typ == LOG_LAST:
                if have_first:
                    buf += payload
                    yield (LOG_FULL, bytes(buf))
                    buf.clear(); have_first = False
                else:
                    yield (LOG_LAST, payload)
            else:
                yield (typ, payload)
    if pending is not None:
        stats["log_incomplete"] += 1


def parse_writebatch(payload: bytes):
    """Decode a WriteBatch payload -> (base_sequence, [(type, key, value)]).

    Returns (None, []) if the payload is not a recognizable WriteBatch."""
    if not payload:
        return None, []
    if len(payload) == 1 and payload[0] == 0:  # kEmptyWriteBatchTag
        return 0, []
    try:
        seq = int.from_bytes(payload[0:8], "little")
        i = 8
        count, i = read_varint32(payload, i)
        entries = []
        for _ in range(count):
            if i >= len(payload):
                break
            typ = payload[i]
            i += 1
            key_len, i = read_varint32(payload, i)
            key = payload[i : i + key_len]
            i += key_len
            value = None
            if typ == kTypeValue:
                val_len, i = read_varint32(payload, i)
                value = payload[i : i + val_len]
                i += val_len
            entries.append((typ, key, value))
        return seq, entries
    except Exception:
        return None, []


# ---------------------------------------------------------------------------
# Manifest (VersionEdit) reader
# ---------------------------------------------------------------------------
# VersionEdit tags (leveldb/version_edit.h)
kComparator = 1
kLogNumber = 2
kNextFileNumber = 3
kLastSequence = 4
kNewFile = 5
kNewFile2 = 6
kDeletedFile = 7


def parse_version_edit(edit: bytes):
    """Parse a VersionEdit -> dict with next_file_number, last_sequence,
    log_number, previous_log_number, files (num -> {level,size,smallest,
    largest}), deleted (set of nums)."""
    i = 0
    n = len(edit)
    out = {
        "comparator": None,
        "log_number": None,
        "previous_log_number": None,
        "next_file_number": None,
        "last_sequence": None,
        "files": {},
        "deleted": set(),
    }
    # known file records accumulate newest-wins by file number
    while i < n:
        tag, i = read_varint32(edit, i)
        if tag == kComparator:
            length, i = read_varint32(edit, i)
            out["comparator"] = edit[i : i + length].decode("utf-8", "replace")
            i += length
        elif tag == kLogNumber:
            out["log_number"], i = read_varint64(edit, i)
        elif tag == kNextFileNumber:
            out["next_file_number"], i = read_varint64(edit, i)
        elif tag == kLastSequence:
            out["last_sequence"], i = read_varint64(edit, i)
        elif tag in (kNewFile, kNewFile2):
            level, i = read_varint64(edit, i)
            num, i = read_varint64(edit, i)
            size, i = read_varint64(edit, i)
            slen, i = read_varint32(edit, i)
            smallest = edit[i : i + slen]
            i += slen
            llen, i = read_varint32(edit, i)
            largest = edit[i : i + llen]
            i += llen
            out["files"][num] = {
                "level": level,
                "size": size,
                "smallest": smallest,
                "largest": largest,
            }
        elif tag == kDeletedFile:
            level, i = read_varint64(edit, i)
            num, i = read_varint64(edit, i)
            out["deleted"].add(num)
            out["files"].pop(num, None)
        else:
            # Unknown tag: skip its payload best-effort. VersionEdit unknown
            # tags are rare; stopping is safer than misinterpreting.
            break
    return out


def read_manifest(leveldb_dir: Path):
    """Read CURRENT -> MANIFEST -> last VersionEdit -> active files/logs."""
    info = {"path": None, "manifest_edit": None, "active": {}, "log_number": None,
            "previous_log_number": None, "next_file_number": None, "last_sequence": None}
    try:
        current = (leveldb_dir / "CURRENT").read_text(encoding="utf-8").strip()
        manifest_name = (leveldb_dir / current).name
        manifest_path = leveldb_dir / manifest_name
        info["path"] = manifest_name
        data = manifest_path.read_bytes()
        # manifest is a log: reassemble records, apply VersionEdits in order
        stats = {}
        files = {}
        deleted_nums = set()
        log_number = next_file_number = last_sequence = None
        # Replay ALL VersionEdits in order (they are incremental: NewFile
        # adds, DeletedFile removes) so the active set is correct — the
        # LAST edit alone may not restate every file.
        for typ, payload in iter_log_records(data, stats):
            if typ not in (LOG_FULL, LOG_LAST):
                continue
            parsed = parse_version_edit(payload)
            if parsed is None:
                continue
            for num, meta in parsed["files"].items():
                files[num] = meta
            for d in parsed["deleted"]:
                files.pop(d, None)
                deleted_nums.add(d)
            if parsed["log_number"] is not None:
                log_number = parsed["log_number"]
            if parsed["next_file_number"] is not None:
                next_file_number = parsed["next_file_number"]
            if parsed["last_sequence"] is not None:
                last_sequence = parsed["last_sequence"]
        info["manifest_edit"] = {"files": files, "deleted": sorted(deleted_nums)}
        info["active"] = files
        info["deleted"] = sorted(deleted_nums)
        info["log_number"] = log_number
        info["previous_log_number"] = None  # not stored per-edit; we read all .log
        info["next_file_number"] = next_file_number
        info["last_sequence"] = last_sequence
        info["manifest_stats"] = stats
    except Exception as e:  # read-only; never raise
        info["error"] = str(e)
    return info


# ---------------------------------------------------------------------------
# SSTable (.ldb) reader
# ---------------------------------------------------------------------------
def _read_block_handle(buf: bytes, i: int):
    offset, i = read_varint64(buf, i)
    size, i = read_varint64(buf, i)
    return (offset, size), i


def _parse_block(payload: bytes):
    """Decode a table block payload (no 5-byte trailer) -> list of
    (internal_key, value), or None if the layout doesn't validate.

    On-disk layout (verified against real blocks): [entries][restart array
    N x u32 LE][num_restarts u32 LE]. A valid block has restarts[0] == 0.
    """
    if len(payload) < 9:
        return None
    num_restarts = int.from_bytes(payload[-4:], "little")
    restart_array_start = len(payload) - 4 - num_restarts * 4
    if num_restarts <= 0 or restart_array_start < 0:
        return None
    restarts = [
        int.from_bytes(payload[restart_array_start + 4 * k : restart_array_start + 4 * k + 4], "little")
        for k in range(num_restarts)
    ]
    if restarts[0] != 0:
        return None
    pos = 0
    key = b""
    ri = 0
    out = []
    n = restart_array_start
    while pos < n:
        if ri < len(restarts) and pos == restarts[ri]:
            key = b""
            ri += 1
        shared, pos = read_varint32(payload, pos)
        non_shared, pos = read_varint32(payload, pos)
        val_len, pos = read_varint32(payload, pos)
        suffix = payload[pos : pos + non_shared]
        pos += non_shared
        value = payload[pos : pos + val_len]
        pos += val_len
        key = key[:shared] + suffix
        out.append((key, value))
    return out


def _decode_block_entries(block: bytes):
    """Yield (internal_key, value) for a block payload, tolerating an
    attached 5-byte trailer by retrying without it."""
    entries = _parse_block(block)
    if entries is None and len(block) > 5:
        entries = _parse_block(block[:-5])
    if not entries:
        return iter(())
    return iter(entries)


def _block_strict_valid(entries):
    """Reject false-positive blocks (garbage decoded from an invalid slice).

    A genuine LevelDB data block holds non-empty entries whose internal keys
    are well-formed (user key + 8-byte (seq<<8|type)), sorted ascending by
    internal key, with sane sequence numbers (< 2^56) and type in (0,1).
    Corrupted/false-positive blocks fail these. Returns True only for a
    plausible real block.
    """
    if not entries:
        return False
    prev = None
    for ikey, _val in entries:
        if len(ikey) <= 8:
            return False
        tag = int.from_bytes(ikey[-8:], "little")
        seq = tag >> 8
        typ = tag & 0xFF
        if seq >= (1 << 56):
            return False
        if typ not in (0, 1):
            return False
        if prev is not None and ikey <= prev:
            return False  # must be strictly ascending (no duplicates/dupes)
        prev = ikey
    return True


def _read_table_block(path: Path, offset: int, size: int):
    """Read one block. The 5-byte trailer (compression u8 + crc32c u32 LE)
    may sit inside the handle-sized region or immediately after it depending
    on the writer; try both and keep the first candidate that decodes to a
    strict-valid block (restarts[0]==0, well-formed/sorted entries, sane seq).
    Falls back to the first lax-valid candidate only if no strict-valid one
    exists. Returns (entries_iter, stats)."""
    stats = {"blocks": 0, "crc_fail": 0, "decompress_fail": 0}
    lax_fallback = None
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            raw = f.read(size + 5)
        if len(raw) < size:
            stats["decompress_fail"] += 1
            return None, stats
        candidates = []
        # Try the handle region as-is and with small leading-byte offsets
        # (some writers/paths prefix the compressed stream); prefer the first
        # candidate that decodes to a strict-valid block.
        for s in range(0, 5):
            if size - s > 0 and len(raw) >= size + 5:
                candidates.append((raw[s:size], raw[size:size + 5]))   # trailer after, data shifted by s
        if size >= 5:
            candidates.append((raw[:size - 5], raw[size - 5:size]))    # trailer inside
        for data, trailer in candidates:
            comp = trailer[0]
            if comp not in (0, 1):
                continue
            try:
                payload = snappy_decompress(data) if comp == 1 else data
            except Exception:
                continue
            entries = _parse_block(payload)
            if not entries:
                continue
            crc_stored = int.from_bytes(trailer[1:5], "little")
            if crc32c(payload) != crc_stored and crc32c(data) != crc_stored:
                stats["crc_fail"] += 1
            stats["blocks"] += 1
            if _block_strict_valid(entries):
                return iter(entries), stats
            if lax_fallback is None:
                lax_fallback = (entries, stats)
        if lax_fallback is not None:
            return iter(lax_fallback[0]), lax_fallback[1]
        stats["decompress_fail"] += 1
        return None, stats
    except Exception:
        stats["decompress_fail"] += 1
        return None, stats


def read_sstable(path: Path):
    """Read an SSTable fully -> list of (user_key, value, sequence, type)
    (internal keys split). Returns (records, stats)."""
    stats = {"data_blocks": 0, "blocks_crc_fail": 0, "blocks_decompress_fail": 0,
             "index_blocks": 0, "error": None}
    records = []
    try:
        raw = path.read_bytes()
        if len(raw) < kFooterLength:
            stats["error"] = "short file"
            return records, stats
        footer = raw[-kFooterLength:]
        magic = int.from_bytes(footer[-8:], "little")
        if magic != LEVELDB_MAGIC:
            stats["error"] = "bad magic"
            return records, stats
        body = footer[:-8]  # 40 bytes: handles + padding
        # parse metaindex then index BlockHandles (varint64 pairs)
        i = 0
        metaindex, i = _read_block_handle(body, i)
        index_handle, i = _read_block_handle(body, i)
        # read index block
        idx_entries, idx_stats = _read_table_block(path, index_handle[0], index_handle[1])
        stats["index_blocks"] += 1
        if idx_entries is None:
            stats["error"] = idx_stats.get("error")
            return records, stats
        # index entries: key=internal key of first key in block, value=BlockHandle
        data_handles = []
        for _key, val in idx_entries:
            try:
                handle, _ = _read_block_handle(val, 0)
                data_handles.append(handle)
            except Exception:
                continue
        for (offset, size) in data_handles:
            entries, stats2 = _read_table_block(path, offset, size)
            stats["data_blocks"] += 1
            stats["blocks_crc_fail"] += stats2.get("crc_fail", 0)
            stats["blocks_decompress_fail"] += stats2.get("decompress_fail", 0)
            if entries is None:
                continue
            for internal_key, value in entries:
                if len(internal_key) <= 8:
                    continue
                user_key = internal_key[:-8]
                tag = int.from_bytes(internal_key[-8:], "little")
                seq = tag >> 8
                typ = tag & 0xFF
                records.append((user_key, value, seq, typ))
    except Exception as e:
        stats["error"] = str(e)
    return records, stats


# ---------------------------------------------------------------------------
# Top-level: read all committed records, resolve latest per user key.
# ---------------------------------------------------------------------------
def read_db_records(leveldb_dir, include_deleted=False):
    """Read active SSTables (per MANIFEST) + all WALs, resolve latest value
    per user key by sequence (tombstones excluded unless include_deleted).

    Returns (resolved: dict[user_key] -> (value, seq, type), stats).
    Read-only."""
    leveldb_dir = Path(leveldb_dir)
    stats = {"sstables_read": 0, "sstables_error": 0, "data_blocks": 0,
             "blocks_crc_fail": 0, "blocks_decompress_fail": 0,
             "wal_log_records": 0, "wal_crc_fail": 0, "wal_batches": 0,
             "wal_entries": 0, "manifest_ok": False, "error": None}
    best = {}  # user_key -> (value, seq, type)
    try:
        if not leveldb_dir.is_dir():
            stats["error"] = "no leveldb dir"
            return {}, stats
        manifest = read_manifest(leveldb_dir)
        stats["manifest_ok"] = "manifest_edit" in manifest
        deleted_nums = set(manifest.get("deleted", []))
        # Read every on-disk .ldb not recorded as deleted, plus the WAL. The
        # MANIFEST active set can be stale (it may reference an absent file and
        # omit live ones), so we do not restrict inclusion to it; per-key
        # latest sequence + tombstones discard superseded values, and files
        # recorded as deleted are excluded explicitly.
        for f in sorted(leveldb_dir.glob("*.ldb")):
            num = int(f.stem.split(".")[-1]) if f.stem.split(".")[-1].isdigit() else None
            if num is None or num in deleted_nums:
                continue
            records, sstats = read_sstable(f)
            if sstats.get("error"):
                stats["sstables_error"] += 1
            stats["data_blocks"] += sstats.get("data_blocks", 0)
            stats["blocks_crc_fail"] += sstats.get("blocks_crc_fail", 0)
            stats["blocks_decompress_fail"] += sstats.get("blocks_decompress_fail", 0)
            stats["sstables_read"] += 1
            for user_key, value, seq, typ in records:
                _consider(best, user_key, value, seq, typ)
        # read all WALs (current + previous); older logs lose on sequence
        for f in sorted(leveldb_dir.glob("*.log")):
            data = f.read_bytes()
            lstats = {}
            for typ, payload in iter_log_records(data, lstats):
                stats["wal_log_records"] += 1
                stats["wal_crc_fail"] += lstats.get("log_crc_fail", 0)
                base_seq, entries = parse_writebatch(payload)
                if base_seq is None:
                    continue
                stats["wal_batches"] += 1
                for k, (typ, key, value) in enumerate(entries):
                    seq = base_seq + k
                    stats["wal_entries"] += 1
                    _consider(best, key, value, seq, typ)
    except Exception as e:
        stats["error"] = str(e)
    # resolve: best already holds highest sequence per key (via _consider)
    resolved = {}
    for user_key, (value, seq, typ) in best.items():
        if typ == kTypeDeletion and not include_deleted:
            continue
        resolved[user_key] = (value, seq, typ)
    return resolved, stats


def _consider(best, user_key, value, seq, typ):
    cur = best.get(user_key)
    if cur is None or seq > cur[1]:
        best[user_key] = (value, seq, typ)


# Convenience: find avatar-ish keys and decode their value text.
def find_keys(resolved, *needles):
    """Return {key: (value, seq, type)} for keys containing any needle (bytes)."""
    out = {}
    for k, v in resolved.items():
        if any(nd in k for nd in needles):
            out[k] = v
    return out
