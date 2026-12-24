# Envi Vault

Passwords, notes, cards, secret phrases and contacts, locked on your device before they are sent anywhere. We can't read
them.

Vault is a **beta**. It hasn't had an outside security audit yet. Keep a backup, and a paper copy of any secret phrase.

Use it at [vault.envisecrets.com](https://vault.envisecrets.com). It works in any modern browser, installs on phones and
computers, and opens without a connection. You need a free Envi account, which only keeps your devices in sync. It never
opens your Vault.

## How it keeps things safe

- A random key locks every item with XChaCha20-Poly1305. A second key locks secret phrases once more.
- Your master password opens those keys on your device (Argon2id, 64 MB). It is never sent, and neither is anything that
  could be used to guess it.
- A new device needs a code approved on one you already have, or your recovery key.
- The server sees how many items you have, roughly how large they are and when they change. Not what they are.

**What it can't stop.** A bad program or browser extension on your own device can read what you open. And a website is code
that arrives fresh from a server: someone who took over ours could send you different code. The page only runs its own
files, every release is signed, and a job outside our servers compares the live files with that list each hour. That makes
an attack harder and easier to notice. It doesn't rule one out. [More in docs/security.md](docs/security.md).

## The parts

| Folder | What it is |
|---|---|
| `crates/core` | Keys, items, sync, imports and backups, in Rust |
| `crates/web` | The same core for browsers |
| `web` | The web app, and the small server that signs people in |
| `api` | The sync server, which stores locked items |
| `release` | The signed list of files in the current release |

[docs/architecture.md](docs/architecture.md) explains how they work together.

## Run it

You need [Rust with rustup](https://rustup.rs) and [Bun](https://bun.sh).

```bash
make install
make test
```

`make test` runs the whole app in real browsers with a stand-in for Envi Auth. It uses made-up data and touches nothing
online.

## Check a release yourself

```bash
make build check
```

On Linux x64, this builds the app from this source and compares every file with the signed release. Other systems make a
slightly different core. `make watch` compares the live website with the release, on any system.

## Report a problem

Please report security problems privately, through
[GitHub's private reporting](https://github.com/envilabs/envi-vault/security/advisories/new).
