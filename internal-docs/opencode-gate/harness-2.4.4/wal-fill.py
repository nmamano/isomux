# Grows the WAL of an SQLite database by about MB megabytes and exits
# without a checkpoint (a reader holds a snapshot; os._exit skips close).
import os, sqlite3, sys
db, mb = sys.argv[1], int(sys.argv[2])
reader = sqlite3.connect(db, isolation_level=None)
reader.execute("BEGIN"); reader.execute("SELECT count(*) FROM sqlite_master").fetchall()
w = sqlite3.connect(db, isolation_level=None)
w.execute("PRAGMA journal_mode=WAL"); w.execute("PRAGMA wal_autocheckpoint=0")
w.execute("CREATE TABLE IF NOT EXISTS gate_wal_fill (b BLOB)")
blob = os.urandom(1024 * 1024)
for i in range(mb):
    w.execute("BEGIN"); w.execute("INSERT INTO gate_wal_fill VALUES (?)", (blob,)); w.execute("COMMIT")
print(os.path.getsize(db + "-wal") // (1024 * 1024), "MB wal", flush=True)
os._exit(0)
