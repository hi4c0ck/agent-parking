import sys
sys.path.insert(0, 'backend/dashboard')
import leveldb_reader as L
DB = r'C:/Users/user/AppData/Roaming/Hermes/Local Storage/leveldb'
info = L.read_manifest(L.Path(DB))
print("active count:", len(info.get("active", {})))
print("sstables:", sorted(info.get("active", {}).keys()))
print("log_number:", info.get("log_number"), "next_file:", info.get("next_file_number"), "last_seq:", info.get("last_sequence"))
print("manifest_stats:", info.get("manifest_stats"))
resolved, stats = L.read_db_records(L.Path(DB))
print("\nresolved keys:", len(resolved))
print("sstables_read:", stats.get("sstables_read"), "data_blocks:", stats.get("data_blocks"), "wal_log_records:", stats.get("wal_log_records"))
