// Vault's inside, in a worker of its own: the Rust core, what this browser keeps, and sync. The page asks for things by
// name. It gets names and usernames for the list, and one protected value at a time when someone asks to see it.
import init, { Arriving, check_words, Joining, make_passphrase, make_password, Safe, strength } from "./core/vault_web.js";
import wasm from "./core/vault_web_bg.wasm?url";
import { type About, forget, get, lockUp, passkeyKey, type Person, put, unlock } from "./kept";

export type Here = { person: Person | null; ready: boolean; open: boolean; signedOut: boolean; passkey: boolean };
type Args = Record<string, any>;

const SYNC_EVERY = 5 * 60_000;
const LOCK_AFTER = 15;
// The server takes a little more than this at once.
const AT_ONCE = 50;
const SIZE_AT_ONCE = 800_000;

const OFFLINE = "Can't reach Envi. You can keep using Vault here, and changes are sent later.";
const SIGN_IN = "Sign in again to keep syncing.";
const ENDED = "This Vault was deleted or started over on another device. Make a backup here, then sign out and in again.";
const LOCKED = "Vault is locked.";
const TOO_LATE = "This took too long. Go back and try again.";
const said: Record<string, string> = {
  started_over: ENDED,
  not_set_up: ENDED,
  already_set_up: "Another device just set up your Vault. Reload this page.",
  expired: "That code ran out. Go back to get a new one.",
  too_many_items: "Your Vault is full. It can hold 5,000 items.",
  no_key: "The server didn't accept this device's key. Sign out, then add it again.",
};

/** The sync server said no, with its short name for the problem. */
class Refused {
  constructor(readonly code: string) {}
}
const inWords = (problem: unknown) =>
  problem instanceof Refused ? (said[problem.code] ?? "Sync didn't work. Try again later.") : typeof problem === "string" ? problem : "Something went wrong. Try again.";

const ready = init({ module_or_path: wasm });
const tabs = new BroadcastChannel("vault");

let safe: Safe | null = null;
let turn = 0;
let usedAt = Date.now();
let lockAfter = LOCK_AFTER;
let problem: string | null = null;
/** When the server deletes everything, because someone asked it to without having the key. */
let eraseAt: number | null = null;

const tell = (event: "changed" | "synced" | "gone") => postMessage({ event });
/** This page and the other tabs. */
const tellAll = (event: "changed") => {
  tell(event);
  tabs.postMessage(event);
};

// One tab at a time may touch what is kept, and each first takes in what the others did.
const alone = <T>(work: () => Promise<T> | T) => navigator.locks.request("vault", work) as Promise<T>;

function close() {
  safe?.free();
  safe = null;
}

tabs.onmessage = ({ data }) => {
  if (data === "used") return void (usedAt = Date.now());
  if (data === "gone") {
    close();
    return tell("gone");
  }
  if (data === "locked") close();
  tell("changed");
};

/** Null when the vault is locked. Takes in what another tab changed. */
async function current(): Promise<Safe | null> {
  if (safe && Date.now() - usedAt > lockAfter * 60_000) {
    close();
    tell("changed");
  }
  if (!safe) return null;
  const kept = await get("vault");
  if (kept && kept.turn !== turn) {
    safe.reload(kept.copy);
    turn = kept.turn;
  }
  return safe;
}

const look = <T>(work: (safe: Safe) => T | Promise<T>) => alone(async () => {
  const open = await current();
  if (!open) throw LOCKED;
  return work(open);
});

/** The items as they are now, and the lock, which may have come from another device. */
async function keep(open: Safe) {
  const lock = open.lock();
  await put({ vault: { copy: open.copy(), turn: turn + 1 }, ...(lock ? { lock } : {}) });
  turn++;
}

/** Like `look`, and keeps what changed. */
const change = <T>(work: (safe: Safe) => T | Promise<T>) => look(async (open) => {
  try {
    const result = await work(open);
    await keep(open);
    return result;
  } catch (problem) {
    // Half of it may have happened here. What is kept is still whole, so start from that again.
    turn = -1;
    throw problem;
  }
});

/** After someone changed something here. */
function changed() {
  tellAll("changed");
  void sync();
}

// --- signing in ----------------------------------------------------------------------

let access: { token: string; until: number } | null = null;
let signedOut = false;

/** Null when nobody is signed in. */
async function session(): Promise<string | null> {
  if (access && access.until > Date.now() + 30_000) return access.token;
  // Two tabs renewing the same sign-in at once would look like theft.
  return navigator.locks.request("session", async () => {
    const reply = await fetch("/session", { method: "POST" }).catch(() => null);
    if (reply?.status === 401) {
      signedOut = true;
      return null;
    }
    if (!reply?.ok) throw OFFLINE;
    const { token, seconds, person } = await reply.json();
    const about = await get("about");
    const same = about?.person.id === person.id ? about : undefined;
    if (about && !same) {
      if (about.ready) {
        // Never mix two people's vaults.
        await fetch("/session", { method: "DELETE" }).catch(() => null);
        signedOut = true;
        throw `This browser has the Vault of ${about.person.email}. Sign out here first to use another account.`;
      }
      close();
      await forget();
    }
    await put({ about: { ready: same?.ready ?? false, syncedAt: same?.syncedAt ?? null, lockAfter: same?.lockAfter ?? LOCK_AFTER, person } });
    signedOut = false;
    access = { token, until: Date.now() + seconds * 1000 };
    return token;
  });
}

/** `proof` shows the server that this device has the vault's key. It wants that for every change. */
async function call(method: string, path: string, body?: unknown, proof?: string): Promise<any> {
  for (let wait = 5; ; wait *= 2) {
    const token = await session();
    if (!token) throw SIGN_IN;
    const reply = await fetch(`/api${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(proof ? { "X-Vault-Proof": proof } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    // A large import can be too fast for the server.
    if (reply?.status === 429 && wait <= 40) {
      await new Promise((done) => setTimeout(done, wait * 1000));
      continue;
    }
    if (!reply || reply.status >= 500) throw OFFLINE;
    if (reply.status === 401) {
      access = null;
      throw SIGN_IN;
    }
    const value = await reply.json().catch(() => { throw OFFLINE; });
    if (!reply.ok) throw new Refused(value.code);
    return value;
  }
}

// --- sync ----------------------------------------------------------------------------

let syncing: Promise<void> | null = null;
let again = false;

/** Brings both sides up to date. Asking during a sync runs it once more. */
function sync(): Promise<void> {
  again = true;
  syncing ??= (async () => {
    while (again) {
      again = false;
      await navigator.locks.request("sync", once);
    }
  })().finally(() => (syncing = null));
  return syncing;
}

async function once() {
  if (!(await alone(current).catch(() => null))) return;
  try {
    const unreadable = await settle();
    problem = unreadable ? `${unreadable} synced items couldn't be read. They may come from a newer version of Vault. Reload to update.` : null;
    const about = await get("about");
    if (about) await put({ about: { ...about, syncedAt: Math.floor(Date.now() / 1000) } });
  } catch (caught) {
    // Locking in the middle isn't a problem: unlocking tries again.
    if (caught !== LOCKED) problem = inWords(caught);
  }
  tell("synced");
}

async function settle() {
  let unreadable = 0;
  // Another device can get in between reading and sending. Then read again.
  for (let round = 0; round < 5; round++) {
    for (;;) {
      const { name, place } = await look((vault) => ({ name: vault.name(), place: vault.place() }));
      const page = await call("GET", `/items?name=${name}&since=${place}`);
      eraseAt = page.eraseAt;
      if (page.items.length || page.place !== place) {
        const done = JSON.parse(await change((vault) => vault.receive(JSON.stringify(page.items), page.place)));
        unreadable += done.unreadable;
        if (done.changed) tellAll("changed");
      }
      if (!page.more || page.place <= place) break;
    }
    for (;;) {
      const { name, proof, items } = await look((vault) => ({ name: vault.name(), proof: vault.proof(), items: JSON.parse(vault.changes(AT_ONCE, SIZE_AT_ONCE)) }));
      if (!items.length) return unreadable;
      const { refused } = await call("POST", "/items", { name, items }, proof);
      await change((vault) => vault.sent(JSON.stringify(refused)));
      if (refused.length) break;
    }
  }
  throw new Refused("problem");
}

// --- setting up this browser ---------------------------------------------------------

/** Keys that came in and wait for the person's master password. */
let arriving: { keys: Arriving; recovery?: string } | null = null;
let joining: { id: string; with: Joining } | null = null;

/** The keys came from another device or the recovery key. The items, and the password's lock, follow. */
async function arrive(keys: Arriving) {
  await alone(async () => {
    if ((await get("about"))?.ready) throw "Vault was just set up in another tab. Reload this page.";
    await forget("vault", "lock", "passkey");
    close();
    turn = 0;
    safe = keys.open();
    usedAt = Date.now();
    await keep(safe);
  });
  arriving?.keys.free();
  arriving = { keys };
  await sync();
}

async function settled() {
  arriving?.keys.free();
  arriving = null;
  await put({ about: { ...(await get("about"))!, ready: true } });
  tellAll("changed");
  void sync();
}

// --- what the page may ask for -------------------------------------------------------

async function openWith(made: Safe) {
  close();
  safe = made;
  usedAt = Date.now();
  // The core emptied old things from the trash, so what is kept may be behind.
  turn = (await get("vault"))!.turn;
  await keep(safe);
  tell("changed");
}

const commands: Record<string, (args: Args) => unknown> = {
  here: async (): Promise<Here> => {
    if (!(await get("about"))?.ready) await session();
    const [about, passkey] = [await get("about"), await get("passkey")];
    lockAfter = about?.lockAfter ?? LOCK_AFTER;
    const open = about?.ready ? !!(await alone(current)) : false;
    return { person: about?.person ?? null, ready: about?.ready ?? false, open, signedOut, passkey: !!passkey };
  },

  // --- setting up ---
  begin: async () => {
    arriving?.keys.free();
    arriving = null;
    close();
    let account;
    try {
      account = await call("GET", "/account");
    } catch (e) {
      if (!(e instanceof Refused && e.code === "not_set_up")) throw e;
      return { state: "first" };
    }
    joining?.with.free();
    const join = new Joining();
    const { code, id, proof } = JSON.parse(join.ask());
    await call("POST", "/joins", { id, proof });
    joining = { id, with: join };
    return { state: "join", code, eraseAt: account.eraseAt };
  },
  /** A new vault. The server learns of it after the person saved the recovery key. */
  create: async ({ password }) => {
    const keys = new Arriving();
    const made = keys.open();
    try {
      keys.set_password(made, password);
    } catch (e) {
      keys.free();
      throw e;
    }
    close();
    safe = made;
    usedAt = Date.now();
    const { recoveryKey, recovery } = JSON.parse(keys.recovery());
    arriving = { keys, recovery };
    return recoveryKey;
  },
  created: async () => {
    if (!arriving?.recovery || !safe) throw TOO_LATE;
    const { keys, recovery } = arriving;
    await call("POST", "/account", { name: keys.name(), recovery, proof: keys.proof() });
    turn = 0;
    await alone(() => keep(safe!));
    await settled();
  },
  /** True once another device let this one in. */
  joined: async () => {
    if (!joining) throw TOO_LATE;
    const { answer } = await call("GET", `/joins/${joining.id}`);
    if (!answer) return false;
    await arrive(joining.with.answered(answer));
    await call("DELETE", `/joins/${joining.id}`).catch(() => null);
    return true;
  },
  recover: async ({ code }) => {
    const { name, recovery } = await call("GET", "/account");
    await arrive(Arriving.recover(name, recovery, code));
  },
  /** The last step on a new device: the master password it will open with. */
  finish: async ({ password, fresh }) => {
    if (!arriving || !safe) throw TOO_LATE;
    const { keys } = arriving;
    if (fresh) {
      await change((vault) => keys.set_password(vault, password));
    } else {
      if (!safe.lock()) await sync();
      await change((vault) => vault.check_password(password));
    }
    await settled();
  },
  start_over: () => call("DELETE", "/account"),

  // --- the lock ---
  unlock: async ({ password }) => {
    await alone(async () => {
      const [lock, vault] = [await get("lock"), await get("vault")];
      if (!lock || !vault) throw "What this browser kept is gone. Sign out, then add this device again.";
      await openWith(Safe.unlock(lock, vault.copy, password));
    });
    void sync();
  },
  passkey: async () => {
    const kept = await get("passkey");
    return kept ? { id: kept.id, salt: kept.salt } : null;
  },
  unlock_passkey: async ({ secret }) => {
    await alone(async () => {
      const [passkey, vault] = [await get("passkey"), await get("vault")];
      const bytes = passkey && (await unlock(await passkeyKey(secret, passkey.salt), passkey));
      if (!bytes || !vault) throw "That passkey doesn't open this Vault. Use your master password.";
      await openWith(Safe.open_with(bytes, vault.copy));
    });
    void sync();
  },
  /** Turning it on takes the master password, so a passing visitor can't add their own finger. */
  set_passkey: async ({ on, password, id, salt, secret }) => {
    if (!on) return forget("passkey");
    await look(async (vault) => {
      vault.check_password(password);
      const bytes = vault.keys() as Uint8Array<ArrayBuffer>;
      await put({ passkey: { id, salt, ...(await lockUp(await passkeyKey(secret, salt), bytes)) } });
      bytes.fill(0);
    });
  },
  check_password: ({ password }) => look((vault) => vault.check_password(password)),
  lock: () => {
    close();
    tabs.postMessage("locked");
    tell("changed");
  },
  used: () => {
    usedAt = Date.now();
    tabs.postMessage("used");
  },
  wake: () => void sync(),

  // --- items ---
  list: () => look((vault) => ({ items: JSON.parse(vault.list()), eraseAt })),
  trash: () => look((vault) => JSON.parse(vault.trash())),
  item: ({ id }) => look((vault) => JSON.parse(vault.item(id))),
  field: ({ id, which }) => look((vault) => vault.field(id, which) ?? null),
  words: ({ id, password }) => look((vault) => JSON.parse(vault.words(id, password))),
  save: async ({ id, given, password }) => {
    const saved = await change((vault) => vault.save(id ?? undefined, JSON.stringify(given), password ?? undefined));
    changed();
    return saved;
  },
  remove: async ({ id }) => {
    await change((vault) => vault.remove(id));
    changed();
  },
  restore: async ({ id }) => {
    await change((vault) => vault.restore(id));
    changed();
  },
  delete: async ({ id }) => {
    await change((vault) => vault.delete(id));
    changed();
  },
  health: () => look((vault) => JSON.parse(vault.health())),
  make: ({ words, length, digits, signs }) => (words ? make_passphrase(words) : make_password(length, digits, signs)),
  strength: ({ password, known }) => strength(password, known ?? []),
  check_words: ({ words }) => JSON.parse(check_words(words)),

  // --- files ---
  read_file: ({ bytes }) => look((vault) => JSON.parse(vault.read(bytes))),
  open_backup: ({ password }) => look((vault) => JSON.parse(vault.open_backup(password))),
  save_file: async ({ password }) => {
    const count = await change((vault) => vault.save_file(password ?? undefined));
    changed();
    return count;
  },
  forget_file: () => safe?.forget_file(),
  backup: ({ password, filePassword }) => look((vault) => vault.backup(password, filePassword)),
  export: ({ password, phrases }) => look((vault) => vault.export(password, phrases)),

  // --- settings ---
  settings: async () => {
    const [about, passkey, unsent] = [await get("about"), await get("passkey"), await look((vault) => vault.unsent())];
    return {
      person: about?.person ?? null, passkey: !!passkey, lockAfter: about?.lockAfter ?? LOCK_AFTER,
      syncedAt: about?.syncedAt ?? null, problem: problem ?? (signedOut ? SIGN_IN : null), signedOut, unsent, eraseAt,
    };
  },
  set_lock_after: async ({ minutes }) => {
    lockAfter = minutes;
    await put({ about: { ...(await get("about"))!, lockAfter: minutes } as About });
  },
  change_password: async ({ password, next }) => {
    await change((vault) => vault.change_password(password, next));
    changed();
  },
  new_recovery: async ({ password }) => {
    const [name, proof, made] = await look((vault) => [vault.name(), vault.proof(), JSON.parse(vault.new_recovery(password))]);
    await call("PUT", "/account/recovery", { name, recovery: made.recovery }, proof);
    return made.recoveryKey;
  },
  let_in: async ({ code, password }) => {
    await look((vault) => vault.check_password(password));
    const { joins } = await call("GET", "/joins");
    const [name, proof, answer] = await look((vault) => [vault.name(), vault.proof(), JSON.parse(vault.answer(password, JSON.stringify(joins), code) ?? "null")]);
    if (!answer) throw "No device is waiting with that code. Check it, and that both use the same Envi account.";
    await call("PUT", `/joins/${answer.id}`, { name, answer: answer.answer }, proof);
  },
  /** Stops a deletion that someone asked for without the key. */
  keep: async () => {
    const [name, proof] = await look((vault) => [vault.name(), vault.proof()]);
    await call("POST", "/account/keep", { name }, proof);
    eraseAt = null;
    tell("changed");
  },
  delete_vault: async ({ password }) => {
    const proof = await look((vault) => {
      vault.check_password(password);
      return vault.proof();
    });
    await call("DELETE", "/account", undefined, proof);
    await commands.sign_out!({});
  },
  /** Changes the server hasn't got. They are lost when the person signs out here. Null when the vault is locked. */
  unsent: async () => {
    await sync();
    return look((vault) => vault.unsent()).catch(() => null);
  },
  sign_out: async () => {
    await fetch("/session", { method: "DELETE" }).catch(() => null);
    await alone(async () => {
      close();
      await forget();
    });
    tabs.postMessage("gone");
    tell("gone");
  },
};

onmessage = async ({ data: { n, name, args } }) => {
  try {
    await ready;
    postMessage({ n, value: await commands[name]!(args ?? {}) });
  } catch (e) {
    // The name of the problem and nothing else: what someone typed may be in it.
    if (typeof e !== "string" && !(e instanceof Refused)) console.error(name, e instanceof Error ? e.name : "problem");
    postMessage({ n, problem: inWords(e) });
  }
};

setInterval(sync, SYNC_EVERY);
// Locks when nobody has used Vault for a while. `current` checks too, because timers stop in the background.
setInterval(() => {
  if (safe && Date.now() - usedAt > lockAfter * 60_000) {
    close();
    tell("changed");
  }
}, 5_000);
