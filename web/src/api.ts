// The page's side of the worker, and what only a page can do: the clipboard, files and passkeys.
import type { Here } from "./core.worker";
import workerFile from "./core.worker.ts?worker&url";
import { canLock, makePasskey, type Passkey, usePasskey } from "./passkey";

export type { Here };
export type Kind = "login" | "note" | "card" | "phrase" | "contact";
export type Line = { id: string; type: Kind; name: string; about: string; words: string; site: string | null };
export type Protected = "password" | "number" | "code" | "pin";
export type Item = {
  id: string; type: Kind; name: string; notes: string; createdAt: number; changedAt: number;
  username: string; sites: string[];
  holder: string; expiry: string; ending: string; card: string;
  addresses: string[]; count: number;
  phones: string[]; emails: string[]; address: string; birthday: string;
  /** The protected values that are there, and when each old password was replaced. */
  has: Protected[]; old: number[];
};
/** What someone typed. A protected value that is missing stays as it was. */
export type Given = Partial<Pick<Item, "name" | "notes" | "username" | "sites" | "holder" | "expiry" | "addresses" | "phones" | "emails" | "address" | "birthday">> &
  { type: Kind; password?: string; number?: string; code?: string; pin?: string; words?: string; passphrase?: string };
export type Words = { words: string; passphrase: string };
export type Check = { state: "good" } | { state: "unknown"; number: number } | { state: "mistake" } | { state: "count"; count: number };
export type Found = { locked: true } | { locked: false; counts: Record<Kind, number>; notes: string[] };
export type Begin = { state: "first" } | { state: "join"; code: string; eraseAt: number | null };
export type Settings = {
  person: { email: string; username: string | null } | null; passkey: boolean; canPasskey: boolean; lockAfter: number;
  syncedAt: number | null; problem: string | null; signedOut: boolean; unsent: number; eraseAt: number | null;
};

const { trustedTypes } = window as { trustedTypes?: { createPolicy: (name: string, rules: { createScriptURL: (url: string) => string }) => { createScriptURL: (url: string) => string } } };
const ours = [workerFile, "/sw.js"];
/** The browser only starts scripts that pass through here, and these two are all there are. */
const scripts = (trustedTypes?.createPolicy ?? ((_: string, rules: { createScriptURL: (url: string) => string }) => rules)).call(trustedTypes, "envi-vault", {
  createScriptURL: (url: string) => {
    if (!ours.includes(url)) throw new Error("Not one of our scripts");
    return url;
  },
});

const worker = new Worker(scripts.createScriptURL(workerFile), { type: "module" });
const waiting = new Map<number, { done: (value: any) => void; failed: (problem: string) => void }>();
const listeners = new Map<string, Set<() => void>>();
let asked = 0;

worker.onmessage = ({ data }) => {
  if (data.event === "gone") return location.replace("/");
  if (data.event) return emit(data.event);
  const { done, failed } = waiting.get(data.n)!;
  waiting.delete(data.n);
  if ("problem" in data) failed(data.problem);
  else done(data.value);
};
worker.onerror = () => {
  waiting.forEach(({ failed }) => failed("Vault couldn't start. Update your browser, then try again."));
  waiting.clear();
};

const emit = (event: string) => listeners.get(event)?.forEach((run) => run());
const ask = <T = void>(name: string, args?: object) => new Promise<T>((done, failed) => {
  waiting.set(++asked, { done, failed });
  worker.postMessage({ n: asked, name, args });
});

export const says = (problem: unknown) => (typeof problem === "string" ? problem : "Something went wrong. Try again.");

const CLEAR_AFTER = 30_000;
let clearing = 0;
const clear = () => {
  if (!clearing || Date.now() < clearing) return;
  // Browsers only allow this while the page is in front. Otherwise it happens when the person comes back.
  navigator.clipboard.writeText("").then(() => (clearing = 0), () => {});
};
addEventListener("focus", clear);

/** Safari only allows copying during a tap, so it gets a promise of the text instead of waiting for it. */
async function copy(text: Promise<string>, secret = true) {
  const blob = text.then((plain) => new Blob([plain], { type: "text/plain" }));
  // Without this a failed look-up is also reported as an error nobody handled.
  blob.catch(() => {});
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).catch(async () => {
    await text;
    throw "Couldn't copy it. Try again.";
  });
  clearing = secret ? Date.now() + CLEAR_AFTER : 0;
  if (secret) setTimeout(clear, CLEAR_AFTER + 50);
}

function download(content: BlobPart, name: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
const today = () => new Date().toLocaleDateString("sv");

export const api = {
  on: (event: "changed" | "synced", run: () => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(run);
    return () => void listeners.get(event)!.delete(run);
  },
  here: () => ask<Here>("here"),
  signIn: () => location.assign("/sign-in"),

  begin: () => ask<Begin>("begin"),
  create: (password: string) => ask<string>("create", { password }),
  created: () => ask("created"),
  joined: () => ask<boolean>("joined"),
  recover: (code: string) => ask("recover", { code }),
  finish: (password: string, fresh: boolean) => ask("finish", { password, fresh }),
  startOver: () => ask<{ eraseAt: number }>("start_over"),

  unlock: (password: string) => ask("unlock", { password }),
  unlockWithPasskey: async () => {
    const passkey = await ask<Passkey | null>("passkey");
    if (passkey) await ask("unlock_passkey", { secret: await usePasskey(passkey) });
  },
  lock: () => ask("lock"),

  list: () => ask<{ items: Line[]; eraseAt: number | null }>("list"),
  trash: () => ask<Line[]>("trash"),
  item: (id: string) => ask<Item>("item", { id }),
  field: (id: string, which: string) => ask<string | null>("field", { id, which }),
  words: (id: string, password: string) => ask<Words>("words", { id, password }),
  save: (id: string | null, given: Given, password?: string) => ask<string>("save", { id, given, password }),
  remove: (id: string) => ask("remove", { id }),
  restore: (id: string) => ask("restore", { id }),
  delete: (id: string) => ask("delete", { id }),
  health: () => ask<{ weak: string[]; reused: string[][] }>("health"),
  make: (how: { words: number } | { length: number; digits: boolean; signs: boolean }) => ask<string>("make", how),
  strength: (password: string, known: string[] = []) => ask<number>("strength", { password, known }),
  checkWords: (words: string) => ask<Check>("check_words", { words }),
  copyField: (id: string, which: string) => copy(ask<string>("field", { id, which })),
  copyText: (text: string, secret = false) => copy(Promise.resolve(text), secret),

  readFile: async (file: File) => {
    if (file.size > 50_000_000) throw "That file is too large.";
    return ask<Found>("read_file", { bytes: new Uint8Array(await file.arrayBuffer()) });
  },
  openBackup: (password: string) => ask<Found>("open_backup", { password }),
  saveFile: (password?: string) => ask<number>("save_file", { password }),
  forgetFile: () => ask("forget_file"),
  backup: async (password: string, filePassword: string) =>
    download(await ask<Uint8Array<ArrayBuffer>>("backup", { password, filePassword }), `Envi Vault ${today()}.envivault`, "application/octet-stream"),
  export: async (password: string, phrases: boolean) =>
    download(await ask<string>("export", { password, phrases }), `Envi Vault ${today()} not locked.json`, "application/json"),

  settings: async (): Promise<Settings> => ({ ...(await ask<Settings>("settings")), canPasskey: await canLock() }),
  setLockAfter: (minutes: number) => ask("set_lock_after", { minutes }),
  usePasskey: async (password: string) => {
    await ask("check_password", { password });
    const { person } = await ask<Here>("here");
    await ask("set_passkey", { on: true, password, ...(await makePasskey(person?.email ?? "Envi Vault")) });
  },
  stopPasskey: () => ask("set_passkey", { on: false }),
  changePassword: (password: string, next: string) => ask("change_password", { password, next }),
  newRecovery: (password: string) => ask<string>("new_recovery", { password }),
  letIn: (code: string, password: string) => ask("let_in", { code, password }),
  keep: () => ask("keep"),
  deleteVault: (password: string) => ask("delete_vault", { password }),
  unsent: () => ask<number | null>("unsent"),
  signOut: () => ask("sign_out"),
};

// Vault locks some time after its last use. Coming back is a good moment to sync.
let told = 0;
const used = () => {
  if (Date.now() - told < 10_000) return;
  told = Date.now();
  void ask("used");
};
["pointerdown", "keydown"].forEach((event) => addEventListener(event, used, { passive: true }));
addEventListener("online", () => void ask("wake"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  // First, so a lock that is due shows before anything else.
  emit("changed");
  void ask("wake");
});
if (import.meta.env.PROD) void navigator.serviceWorker?.register(scripts.createScriptURL("/sw.js"));
