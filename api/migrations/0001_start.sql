-- One row for each person with a vault. The server can't open anything here.
CREATE TABLE accounts (
  user_id TEXT PRIMARY KEY,
  -- Which vault this is. Starting over makes a new one, so an old device can't mix the two.
  name TEXT NOT NULL,
  -- The vault's keys, locked with the recovery key.
  recovery TEXT NOT NULL,
  -- The SHA-256 of what a device shows to prove that it has the vault's key.
  proof TEXT NOT NULL,
  -- When everything here is deleted, because someone without the key asked to start over. A device with the key can
  -- stop it until then.
  erase_at INTEGER,
  -- Goes up with every change.
  place INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE items (
  user_id TEXT NOT NULL REFERENCES accounts (user_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  sealed TEXT NOT NULL,
  -- The account's place when this was last changed.
  place INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX items_by_place ON items (user_id, place);

-- New devices waiting to be let in. Each lasts ten minutes.
CREATE TABLE joins (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  -- Lets an old device tell which code belongs to this request.
  proof TEXT NOT NULL,
  -- The vault's keys, locked with that code.
  answer TEXT,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) STRICT, WITHOUT ROWID;
