-- Retain existing encrypted code-based saves and their storage charges.
-- The public endpoint only serves username/password accounts.
CREATE TABLE IF NOT EXISTS saves (
  owner TEXT PRIMARY KEY NOT NULL CHECK(length(owner) = 64),
  version TEXT NOT NULL CHECK(length(version) = 32),
  payload BLOB NOT NULL CHECK(length(payload) BETWEEN 29 AND 1900000)
) STRICT;

-- Keep headroom below 500 MB. Charge 8 KiB per row for small files,
-- indexes and page overhead. The singleton updates in the same statement
-- as the save. A failed CHECK rolls the whole mutation back.
CREATE TABLE IF NOT EXISTS save_usage (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  bytes INTEGER NOT NULL CHECK(bytes >= 0)
    CONSTRAINT save_capacity CHECK(bytes <= 384000000)
) STRICT;
INSERT OR IGNORE INTO save_usage(id,bytes) VALUES(1,0);

CREATE TRIGGER IF NOT EXISTS save_insert AFTER INSERT ON saves BEGIN
  UPDATE save_usage SET bytes = bytes + length(NEW.payload) + 8192 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS save_update AFTER UPDATE OF payload ON saves BEGIN
  UPDATE save_usage SET bytes = bytes + length(NEW.payload) - length(OLD.payload) WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS save_delete AFTER DELETE ON saves BEGIN
  UPDATE save_usage SET bytes = bytes - length(OLD.payload) - 8192 WHERE id = 1;
END;

-- The username digest is the public lookup key, not authorization. Neither
-- plaintext usernames, passwords, bearer tokens nor decryption keys are stored.
CREATE TABLE IF NOT EXISTS named_saves (
  login TEXT PRIMARY KEY NOT NULL CHECK(length(login)=64 AND login NOT GLOB '*[^0-9a-f]*'),
  salt TEXT NOT NULL CHECK(length(salt)=32 AND salt NOT GLOB '*[^0-9a-f]*'),
  owner TEXT NOT NULL CHECK(length(owner)=64 AND owner NOT GLOB '*[^0-9a-f]*'),
  version TEXT NOT NULL CHECK(length(version)=32 AND version NOT GLOB '*[^0-9a-f]*'),
  payload BLOB NOT NULL CHECK(length(payload) BETWEEN 29 AND 1900000)
) STRICT;
CREATE TABLE IF NOT EXISTS named_save_history (
  seq INTEGER PRIMARY KEY,
  login TEXT NOT NULL REFERENCES named_saves(login) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK(length(version)=32 AND version NOT GLOB '*[^0-9a-f]*'),
  payload BLOB NOT NULL CHECK(length(payload) BETWEEN 29 AND 1900000),
  UNIQUE(login,version)
) STRICT;
CREATE INDEX IF NOT EXISTS named_save_order ON named_save_history(login,seq DESC);

CREATE TRIGGER IF NOT EXISTS named_save_insert AFTER INSERT ON named_saves BEGIN
  UPDATE save_usage SET bytes=bytes+length(NEW.payload)+8192 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS named_history_insert AFTER INSERT ON named_save_history BEGIN
  UPDATE save_usage SET bytes=bytes+length(NEW.payload)+8192 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS named_history_delete AFTER DELETE ON named_save_history BEGIN
  UPDATE save_usage SET bytes=bytes-length(OLD.payload)-8192 WHERE id=1;
END;
-- Prune before charging for the replacement. If the final charge exceeds
-- capacity SQLite rolls the entire UPDATE back, including any pruned row.
CREATE TRIGGER IF NOT EXISTS named_save_update AFTER UPDATE OF payload ON named_saves BEGIN
  DELETE FROM named_save_history WHERE login=OLD.login AND seq NOT IN (
    SELECT seq FROM named_save_history WHERE login=OLD.login ORDER BY seq DESC LIMIT 2
  );
  UPDATE save_usage SET bytes=bytes+length(NEW.payload)-length(OLD.payload) WHERE id=1;
  INSERT INTO named_save_history(login,version,payload) VALUES(OLD.login,OLD.version,OLD.payload);
END;
CREATE TRIGGER IF NOT EXISTS named_save_delete AFTER DELETE ON named_saves BEGIN
  -- Also clear history when running on SQLite with foreign keys disabled.
  DELETE FROM named_save_history WHERE login=OLD.login;
  UPDATE save_usage SET bytes=bytes-length(OLD.payload)-8192 WHERE id=1;
END;
