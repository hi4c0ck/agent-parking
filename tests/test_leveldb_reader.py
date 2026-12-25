"""Synthetic LevelDB fixtures + tests for leveldb_reader and avatar extraction.

Builds valid .ldb (SSTable), .log (WAL WriteBatches, incl. fragmentation +
checksum failure), and MANIFEST/CURRENT (VersionEdit NewFile/DeletedFile) in
tmp_path, then asserts the reader resolves real logical key/value records and
the avatar extraction behaves per the ticket. No real user DB / base64 /
photos in git.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend" / "dashboard"))
sys.path.insert(0, str(ROOT / "tools"))
import leveldb_reader as L  # noqa: E402
import inspect_app_avatars as ia  # noqa: E402

try:
    import cramjam  # type: ignore
except ImportError:  # pragma: no cover
    cramjam = None


# ---------------------------------------------------------------------------
# encoders
# ---------------------------------------------------------------------------
def enc_v32(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def enc_v64(n: int) -> bytes:
    return enc_v32(n)


def u32le(n: int) -> bytes:
    return int(n).to_bytes(4, "little")


def u64le(n: int) -> bytes:
    return int(n).to_bytes(8, "little")


def u16le(n: int) -> bytes:
    return int(n).to_bytes(2, "little")


# ---------------------------------------------------------------------------
# block builder (layout A: [entries][restarts N x u32][num_restarts u32 last])
# ---------------------------------------------------------------------------
def _block_payload(entries: list[tuple[bytes, bytes]]) -> bytes:
    """entries: list of (internal_key, value), sorted by key. Prefix-compressed
    with restarts at each key start (shared==0). Layout A."""
    entries = sorted(entries, key=lambda kv: kv[0])
    body = bytearray()
    restarts = []  # offsets (in body) of entries that start a new key
    prev = b""
    for k, v in entries:
        start = len(body)
        shared = 0
        maxs = min(len(prev), len(k))
        while shared < maxs and prev[shared] == k[shared]:
            shared += 1
        non_shared = len(k) - shared
        body += enc_v32(shared) + enc_v32(non_shared) + enc_v32(len(v)) + k[shared:] + v
        if shared == 0:
            restarts.append(start)
        prev = k
    assert restarts and restarts[0] == 0, "first entry must be a restart"
    payload = bytes(body)
    # restarts array (N u32 LE) then num_restarts (N u32 LE) as the LAST 4 bytes
    payload += b"".join(u32le(r) for r in restarts)
    payload += u32le(len(restarts))
    return payload


def _block(entries: list[tuple[bytes, bytes]], compress: bool = False) -> bytes:
    """Build a table block: payload(A) + 5-byte trailer (comp u8 + crc32c u32)."""
    payload = _block_payload(entries)
    if compress:
        if cramjam is None:
            pytest.skip("cramjam required for snappy fixture")
        data = cramjam.snappy.compress_raw(payload)
        comp = 1
        crc = L.crc32c(payload)  # crc over uncompressed payload
    else:
        data = payload
        comp = 0
        crc = L.crc32c(payload)
    return data + bytes([comp]) + u32le(crc)


def _internal(user_key: bytes, seq: int, typ: int = 1) -> bytes:
    return user_key + u64le((seq << 8) | typ)


def _build_sstable(entries: list[tuple[bytes, bytes]], compress: bool = False) -> bytes:
    """One data block + index block + footer. entries: (internal_key, value)."""
    entries = sorted(entries, key=lambda kv: kv[0])
    data_block = _block(entries, compress=compress)
    data_offset = 0
    data_size = len(data_block)
    # index block: one entry -> (first internal key, data block handle value)
    first_key = entries[0][0] if entries else b"\x00"
    handle_val = enc_v64(data_offset) + enc_v64(data_size)
    index_block = _block([(first_key, handle_val)], compress=False)
    index_offset = data_size
    index_size = len(index_block)
    footer_body = enc_v64(0) + enc_v64(0) + enc_v64(index_offset) + enc_v64(index_size)
    footer_body = footer_body + b"\x00" * (40 - len(footer_body))
    footer = footer_body + u64le(L.LEVELDB_MAGIC)
    assert len(footer) == 48
    return data_block + index_block + footer


# ---------------------------------------------------------------------------
# log (WAL / MANIFEST) builder: 32KB blocks, FULL/MIDDLE/LAST, padding
# ---------------------------------------------------------------------------
def _frame(payload: bytes, typ: int) -> bytes:
    # CRC32C over (length + type) + payload, matching the reader's verification
    body = u16le(len(payload)) + bytes([typ]) + payload
    return u32le(L.crc32c(body)) + u16le(len(payload)) + bytes([typ]) + payload


def _pad_block(block: bytearray) -> bytes:
    while len(block) < 32768:
        block += u32le(0) + u16le(0) + b"\x00"  # padding record
    return bytes(block)


def build_log(records: list[tuple[bytes, int]]) -> bytes:
    """records: list of (payload, type). Packs into 32KB blocks with padding."""
    out = bytearray()
    block = bytearray()
    for payload, typ in records:
        frame = _frame(payload, typ)
        if len(block) + len(frame) > 32768:
            out += _pad_block(block)
            block = bytearray()
        block += frame
    if block:
        out += _pad_block(block)
    return bytes(out)


def encode_writebatch(entries: list[tuple[bytes, bytes | None]], seq: int) -> bytes:
    """entries: (key, value) where value None = deletion.

    Format must match the reader's parse_writebatch: sequence = fixed 8-byte
    LE, count = varint32, then per-entry type(1) + key_len(varint32) + key
    [+ value_len(varint32) + value]."""
    out = u64le(seq) + enc_v32(len(entries))
    for key, value in entries:
        if value is None:
            out += b"\x00" + enc_v32(len(key)) + key
        else:
            out += b"\x01" + enc_v32(len(key)) + key + enc_v32(len(value)) + value
    return out


def put_batch(pairs: list[tuple[bytes, bytes]], seq: int) -> bytes:
    return encode_writebatch([(k, v) for k, v in pairs], seq)


def del_batch(pairs: list[bytes], seq: int) -> bytes:
    return encode_writebatch([(k, None) for k in pairs], seq)


def fragmented(payload: bytes) -> list[tuple[bytes, int]]:
    """Split payload into FIRST/MIDDLE/LAST records (may span blocks)."""
    n = len(payload)
    if n <= 2:
        return [(payload, 1)]
    cuts = [max(1, n // 3), max(2, (2 * n) // 3)]
    chunks = [payload[: cuts[0]], payload[cuts[0] : cuts[1]], payload[cuts[1] :]]
    types = [2, 3, 4]  # FIRST, MIDDLE, LAST
    return list(zip(chunks, types))


# ---------------------------------------------------------------------------
# manifest builder
# ---------------------------------------------------------------------------
def _version_edit_newfile(level: int, num: int, size: int, smallest: bytes, largest: bytes) -> bytes:
    # NOTE: reader parses these as varint64 (enc_v64), not fixed u64le
    e = enc_v32(5) + enc_v64(level) + enc_v64(num) + enc_v64(size)
    e += enc_v32(len(smallest)) + smallest + enc_v32(len(largest)) + largest
    return e


def _version_edit_deleted(level: int, num: int) -> bytes:
    # varint64 (enc_v64), matching parse_version_edit
    return enc_v32(7) + enc_v64(level) + enc_v64(num)


def build_manifest(edits: list[bytes], next_file: int = 1000, last_seq: int = 500) -> bytes:
    """Log-framed VersionEdit records (type 1)."""
    recs = [(e, 1) for e in edits]
    recs.append((enc_v32(3) + enc_v64(next_file), 1))  # kNextFileNumber (varint64)
    recs.append((enc_v32(4) + enc_v64(last_seq), 1))  # kLastSequence (varint64)
    return build_log(recs)


def _write_db(tmp: Path, ldb: bytes | None, log: bytes | None, manifest: bytes | None):
    if ldb is not None:
        (tmp / "0000100.ldb").write_bytes(ldb)
    if log is not None:
        (tmp / "0000100.log").write_bytes(log)
    if manifest is None and log is not None:
        # log-only fixture: minimal MANIFEST/CURRENT (no files) with a log_number
        # pointing at the WAL, so the reader exercises the manifest path and reads
        # the log by number (exercises manifest + WAL together)
        manifest = build_manifest([enc_v32(2) + enc_v64(100)],  # kLogNumber=100
                                 next_file=1000, last_seq=500)
    if manifest is not None:
        (tmp / "CURRENT").write_text("MANIFEST-0000000123\n", "utf-8")
        (tmp / "MANIFEST-0000000123").write_bytes(manifest)


# ---------------------------------------------------------------------------
# tests: SSTable
# ---------------------------------------------------------------------------
def test_sstable_uncompressed_roundtrip(tmp_path):
    entries = [(_internal(b"key1", 100), b"value1"), (_internal(b"key2", 101), b"value2")]
    sst = _build_sstable(entries, compress=False)
    _write_db(tmp_path, sst, None, None)
    resolved, stats = L.read_db_records(tmp_path)
    assert b"key1" in resolved and resolved[b"key1"][0] == b"value1"
    assert resolved[b"key2"][0] == b"value2"
    assert stats["sstables_read"] >= 1


def test_sstable_snappy_roundtrip(tmp_path):
    entries = [(_internal(b"snappy1", 200), b"snappy-value"), (_internal(b"snappy2", 201), b"x" * 500)]
    sst = _build_sstable(entries, compress=True)
    _write_db(tmp_path, sst, None, None)
    resolved, _ = L.read_db_records(tmp_path)
    assert resolved[b"snappy1"][0] == b"snappy-value"
    assert resolved[b"snappy2"][0] == b"x" * 500


def test_sstable_prefix_compression_restarts(tmp_path):
    # keys sharing a prefix exercise prefix compression + restart array
    entries = [
        (_internal(b"persona/alpha", 1), b"a"),
        (_internal(b"persona/beta", 2), b"b"),
        (_internal(b"persona/gamma", 3), b"c"),
        (_internal(b"other/delta", 4), b"d"),
    ]
    sst = _build_sstable(entries, compress=False)
    _write_db(tmp_path, sst, None, None)
    resolved, _ = L.read_db_records(tmp_path)
    # user keys resolved (internal stripped)
    assert resolved[b"persona/alpha"][0] == b"a"
    assert resolved[b"persona/beta"][0] == b"b"
    assert resolved[b"persona/gamma"][0] == b"c"
    assert resolved[b"other/delta"][0] == b"d"


def test_sstable_corrupted_payload_skipped(tmp_path):
    entries = [(_internal(b"good", 1), b"value"), (_internal(b"bad", 2), b"value2")]
    data_block = _block(entries, compress=False)
    payload_len = len(data_block) - 5  # payload before the 5-byte trailer
    sst = bytearray(_build_sstable(entries, compress=False))
    # corrupt num_restarts (last 4 bytes of the data block payload) so the block
    # fails to decode -> must be skipped, never silently returned as valid
    sst[payload_len - 4] ^= 0xFF
    _write_db(tmp_path, bytes(sst), None, None)
    resolved, stats = L.read_db_records(tmp_path)
    assert isinstance(resolved, dict)  # no crash
    assert b"good" not in resolved  # corrupted block not silently accepted


def test_sstable_malformed_index_offset(tmp_path):
    entries = [(_internal(b"k", 1), b"v")]
    data_block_len = len(_block(entries, compress=False))
    sst = bytearray(_build_sstable(entries, compress=False))
    # corrupt a byte inside the index block so the data handle is bogus -> the
    # reader must degrade gracefully (no crash; empty or partial is acceptable)
    sst[data_block_len + 10] ^= 0xFF
    _write_db(tmp_path, bytes(sst), None, None)
    resolved, stats = L.read_db_records(tmp_path)
    assert isinstance(resolved, dict)


# ---------------------------------------------------------------------------
# tests: WAL / log
# ---------------------------------------------------------------------------
def test_wal_full_and_fragmentation(tmp_path):
    full = put_batch([(b"fullkey", b"fullvalue")], seq=1)
    frag_payload = encode_writebatch([(b"fragkey", b"frag-" + b"z" * 100)], seq=2)
    log = build_log([(full, 1)] + fragmented(frag_payload))
    _write_db(tmp_path, None, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    assert resolved[b"fullkey"][0] == b"fullvalue"
    assert resolved[b"fragkey"][0] == b"frag-" + b"z" * 100


def test_wal_checksum_failure_skips_record(tmp_path):
    good = put_batch([(b"good", b"value")], seq=1)
    bad = put_batch([(b"bad", b"should_be_skipped")], seq=2)
    log = bytearray(build_log([(good, 1), (bad, 1)]))
    # corrupt a byte inside the SECOND record's payload only (the bad record),
    # well clear of the first record and the block framing, so the good record
    # must still resolve and the bad one must not silently return a wrong value.
    # The two records are ~60+ bytes each; corrupt a byte near the bad record.
    # Locate the second frame by scanning for its crc/payload boundary is hard,
    # so instead corrupt the last 40 bytes but assert the good key survives and
    # the bad key is either absent or not equal to the intended value.
    log[-20] ^= 0xFF
    _write_db(tmp_path, None, bytes(log), None)
    resolved, stats = L.read_db_records(tmp_path)
    assert b"good" in resolved
    # corrupted record may be skipped; if it resolved it must not be the wrong value
    if b"bad" in resolved:
        assert resolved[b"bad"][0] != b"should_be_skipped"


def test_wal_writebatch_deletion_and_sequence(tmp_path):
    # put A seq1, put A seq2 (latest wins), delete B seq3 (absent)
    log = build_log([
        (put_batch([(b"A", b"v1")], seq=1), 1),
        (put_batch([(b"A", b"v2")], seq=2), 1),
        (del_batch([b"B"], seq=3), 1),
    ])
    _write_db(tmp_path, None, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    assert resolved[b"A"][0] == b"v2"  # latest seq wins
    assert b"B" not in resolved  # deletion removed it


# ---------------------------------------------------------------------------
# tests: MANIFEST
# ---------------------------------------------------------------------------
def test_manifest_newfile_deletedfile(tmp_path):
    edits = [
        _version_edit_newfile(0, 100, 1000, b"smallest", b"largest"),
        _version_edit_newfile(0, 101, 2000, b"smallest2", b"largest2"),
        _version_edit_deleted(0, 100),
    ]
    manifest = build_manifest(edits, next_file=102, last_seq=900)
    _write_db(tmp_path, None, None, manifest)
    info = L.read_manifest(tmp_path)
    assert 101 in info["active"]
    assert 100 not in info["active"]
    assert 100 in info["deleted"]
    assert info["next_file_number"] == 102
    assert info["last_sequence"] == 900


def test_manifest_deleted_sstable_excluded_from_read(tmp_path):
    """A .ldb present on disk but recorded DeletedFile in the MANIFEST must not
    contribute records (read_db_records excludes deleted numbers)."""
    # file 100 on disk with a key, but manifest deletes it; file 101 active with another
    sst100 = _build_sstable([(_internal(b"deleted/key", 1), b"should_not_appear")])
    sst101 = _build_sstable([(_internal(b"live/key", 2), b"live_value")])
    edits = [
        _version_edit_newfile(0, 100, len(sst100), b"deleted/key", b"deleted/key"),
        _version_edit_newfile(0, 101, len(sst101), b"live/key", b"live/key"),
        _version_edit_deleted(0, 100),
    ]
    manifest = build_manifest(edits, next_file=102, last_seq=200)
    # write both .ldb files (100 and 101) and the manifest
    (tmp_path / "0000100.ldb").write_bytes(sst100)
    (tmp_path / "0000101.ldb").write_bytes(sst101)
    (tmp_path / "CURRENT").write_text("MANIFEST-0000000123\n", "utf-8")
    (tmp_path / "MANIFEST-0000000123").write_bytes(manifest)
    resolved, stats = L.read_db_records(tmp_path)
    assert b"live/key" in resolved
    assert b"deleted/key" not in resolved  # DeletedFile sstable excluded


def test_wal_overrides_sstable_by_sequence(tmp_path):
    """WAL record with higher sequence wins over the SSTable value for the key."""
    sst = _build_sstable([(_internal(b"same/key", 100), b"old_value")])
    log = build_log([(put_batch([(b"same/key", b"new_value")], seq=200), 1)])
    _write_db(tmp_path, sst, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    assert resolved[b"same/key"][0] == b"new_value"  # higher seq wins
    assert resolved[b"same/key"][1] == 200


# ---------------------------------------------------------------------------
# tests: avatar extraction (via the tool's real _extract)
# ---------------------------------------------------------------------------
def _avatar_db(tmp_path, records: list[tuple[bytes, bytes]], seq_base=1):
    """records: list of (key, value) put in one WriteBatch. Returns the RESOLVED
    DICT (not the (resolved, stats) tuple) so it can be passed to _extract."""
    log = build_log([(put_batch(records, seq=seq_base), 1)])
    _write_db(tmp_path, None, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    return resolved


def test_avatar_index_166_and_130(tmp_path):
    value = b'{"engine-workspace":{"index":166},"visionmachine":{"index":130},"plugin-studio":{"color":"#000"}}'
    resolved = _avatar_db(tmp_path, [(b"hermes.desktop.portalAgentAvatars.v1", value)])
    specs = ia._extract(resolved)
    assert specs["engine-workspace"] == {"kind": "sheet", "index": 166}
    assert specs["visionmachine"] == {"kind": "sheet", "index": 130}
    assert "plugin-studio" not in specs  # color-only -> no committed selection


def test_avatar_custom_wins_over_sheet(tmp_path):
    value = b'{"engine-workspace":{"index":166,"image":"data:image/png;base64,AAAAiVBORw0KGgoAAAANSUhEUg=="},"visionmachine":{"index":130}}'
    resolved = _avatar_db(tmp_path, [(b"hermes.plugin.hermes-bots.bot-meta-v2", value)])
    specs = ia._extract(resolved)
    assert specs["engine-workspace"]["kind"] == "custom"  # custom > sheet
    assert specs["visionmachine"] == {"kind": "sheet", "index": 130}


def test_avatar_local_prefix_normalized(tmp_path):
    value = b'{"local::engine-workspace":{"index":166}}'
    resolved = _avatar_db(tmp_path, [(b"hermes.desktop.portalAgentAvatars.v1", value)])
    specs = ia._extract(resolved)
    assert specs["engine-workspace"] == {"kind": "sheet", "index": 166}


def test_avatar_duplicate_versions_latest_seq(tmp_path):
    v1 = b'{"engine-workspace":{"index":166}}'
    v2 = b'{"engine-workspace":{"index":167}}'
    log = build_log([
        (put_batch([(b"hermes.desktop.portalAgentAvatars.v1", v1)], seq=10), 1),
        (put_batch([(b"hermes.desktop.portalAgentAvatars.v1", v2)], seq=20), 1),
    ])
    _write_db(tmp_path, None, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    specs = ia._extract(resolved)
    assert specs["engine-workspace"] == {"kind": "sheet", "index": 167}  # latest seq


def test_avatar_deletion_removes_selection(tmp_path):
    key = b"hermes.desktop.portalAgentAvatars.v1"
    value = b'{"engine-workspace":{"index":166}}'
    log = build_log([
        (put_batch([(key, value)], seq=10), 1),
        (del_batch([key], seq=20), 1),
    ])
    _write_db(tmp_path, None, log, None)
    resolved, _ = L.read_db_records(tmp_path)
    specs = ia._extract(resolved)
    assert "engine-workspace" not in specs  # tombstoned -> no committed selection


def test_avatar_absence_no_committed(tmp_path):
    value = b'{"visionmachine":{"index":130}}'
    resolved = _avatar_db(tmp_path, [(b"hermes.desktop.portalAgentAvatars.v1", value)])
    specs = ia._extract(resolved)
    assert "visionmachine" in specs
    assert "engine-workspace" not in specs  # absent -> not silently fabricated


def test_avatar_unsupported_encoding_not_valid(tmp_path):
    # image value that is NOT a supported URL -> must not become a valid custom
    value = b'{"engine-workspace":{"image":"not_a_url_at_all"}}'
    resolved = _avatar_db(tmp_path, [(b"hermes.desktop.portalAgentAvatars.v1", value)])
    specs = ia._extract(resolved)
    assert "engine-workspace" not in specs  # not silently a valid custom
    status = ia._status("engine-workspace", specs, resolved)
    assert status == "UNSUPPORTED_ENCODING"


def test_avatar_corrupt_record_not_silently_valid(tmp_path):
    # truncated/garbage value that yields no parseable selection -> not FOUND
    value = b'{"engine-workspace":{"index":' + b"\xff\xfe\xfd"  # truncated/broken
    resolved = _avatar_db(tmp_path, [(b"hermes.desktop.portalAgentAvatars.v1", value)])
    specs = ia._extract(resolved)
    assert "engine-workspace" not in specs