# How it works

```
page  <->  worker (Rust core)  <->  web server (vault.)  <->  sync server (api.vault.)  <->  D1
                 |                        |
          IndexedDB, locked          Envi Auth
```

**The core** (`crates/core`) does everything that matters for safety, and has no idea it is in a browser. `keys.rs` makes
and locks keys, `item.rs` says what an item is, `store.rs` keeps them and merges changes, `import/` reads other apps' files
and `backup.rs` writes ours.

**The worker** (`web/src/core.worker.ts`) holds the open vault. It keeps the locked copy in IndexedDB, locks after some
time without use, talks to the servers, and makes sure that only one tab writes at a time.

**The page** (`web/src/*.tsx`) asks the worker for things by name (`web/src/api.ts`). Lists have names and usernames. A
password, card number or phrase comes one at a time.

**The web server** (`web/server/worker.ts`) signs people in with Envi Auth. The long-lived sign-in is in a cookie that the
page can't read. The page gets a token that works for ten minutes. Everything under `/api` goes on to the sync server.

**The sync server** (`api/src/worker.ts`) is a post office for locked boxes.

## Syncing

Every item has a version. A device sends a change with the version it replaces, and the server refuses it when that isn't
the newest any more. The device then takes in the other change, merges, and sends again. When two devices changed the same
item, the later change wins and the other side's password goes into the item's old passwords. Deleted items stay in the
trash for 30 days.

The master password's lock is an item too, with an id of 32 zeros. That is how a new master password reaches the other
devices.

## Adding a device

The new device shows a code of 60 random bits and sends the server a small box locked with it. On a known device, the
person types the code and their master password. The known device finds the box that the code opens, and answers with both
keys, locked with the same code. The code itself never goes to a server.

## Sync server

All need a sign-in for Vault. Those marked * also need `X-Vault-Proof`, a value only a device with the vault key can make.

| Request | What it does |
|---|---|
| `GET /account` | The vault's name, its recovery box, and when it will be deleted if someone asked |
| `POST /account` | Sets up a vault: `{name, recovery, proof}` |
| `PUT /account/recovery` * | A new recovery box: `{name, recovery}` |
| `DELETE /account` | Deletes everything: at once with the proof, after three days without |
| `POST /account/keep` * | Stops that: `{name}` |
| `GET /items?name=&since=` | Changes after a place in the list, 200 at a time |
| `POST /items` * | Up to 50 changes: `{name, items: [{id, base, version, sealed}]}`. Answers which were refused |
| `GET /joins`, `POST /joins` | Waiting devices, and a new one: `{id, proof}` |
| `GET /joins/:id`, `DELETE /joins/:id` | The answer for a waiting device, and forgetting it |
| `PUT /joins/:id` * | Lets a device in: `{name, answer}` |

## Releases

GitHub builds the files for every commit on main, in public. `make deploy` runs the tests, fetches those files, signs the
list of them on your computer, publishes both servers and compares the live website with the list. Push
`release/latest.json` right after: the hourly job reads it from the main branch, and another one builds the release again
to see that the files are the same.
