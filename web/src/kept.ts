// What this browser keeps. The items are locked with the vault's key, which is only here locked with the master password
// and, when someone turned that on, with a passkey.
export type Person = { id: string; email: string; username: string | null };
export type Locked = { iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer };
/** Opens everything except secret phrases. */
export type Passkeyed = Locked & { id: Uint8Array<ArrayBuffer>; salt: Uint8Array<ArrayBuffer> };
/** `turn` goes up with every change, so a tab notices when another one changed the vault. */
export type Copy = { copy: Uint8Array; turn: number };
export type About = {
  person: Person;
  /** This browser has the vault, with its master password. */
  ready: boolean;
  syncedAt: number | null;
  /** Minutes without use before the vault locks. */
  lockAfter: number;
};
type Everything = { lock: string; passkey: Passkeyed; vault: Copy; about: About };

const STORE = "kept";
let opened: Promise<IDBDatabase> | undefined;

function open() {
  opened ??= new Promise((done, failed) => {
    const request = indexedDB.open("vault", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      // Lets another tab sign out or update.
      request.result.onversionchange = () => request.result.close();
      request.result.onclose = () => (opened = undefined);
      done(request.result);
    };
    request.onerror = () => {
      opened = undefined;
      failed("This browser doesn't let the app keep anything. Private windows can cause this.");
    };
  });
  return opened;
}

const finished = (transaction: IDBTransaction) => new Promise<void>((done, failed) => {
  transaction.oncomplete = () => done();
  transaction.onabort = transaction.onerror = () => failed("This browser couldn't save the change. It may be out of space.");
});

export async function get<K extends keyof Everything>(name: K): Promise<Everything[K] | undefined> {
  const request = (await open()).transaction(STORE).objectStore(STORE).get(name);
  return new Promise((done, failed) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed("This browser couldn't open your Vault.");
  });
}

/** Saves all of it or none of it. */
export async function put(values: Partial<Everything>) {
  const transaction = (await open()).transaction(STORE, "readwrite", { durability: "strict" });
  for (const [name, value] of Object.entries(values)) transaction.objectStore(STORE).put(value, name);
  await finished(transaction);
}

/** Everything, or only what is named. */
export async function forget(...names: (keyof Everything)[]) {
  const transaction = (await open()).transaction(STORE, "readwrite", { durability: "strict" });
  if (names.length) names.forEach((name) => transaction.objectStore(STORE).delete(name));
  else transaction.objectStore(STORE).clear();
  await finished(transaction);
}

export const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

/** Turns what a passkey gives into a key. Only this app, with this passkey, on a device it is on, can get it again. */
export async function passkeyKey(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>) {
  const from = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const info = new TextEncoder().encode("envi-vault passkey v1");
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, from, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function lockUp(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>): Promise<Locked> {
  const iv = random(12);
  return { iv, sealed: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes) };
}

/** Null when it is the wrong key. */
export const unlock = (key: CryptoKey, { iv, sealed }: Locked) =>
  crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, sealed).then((bytes) => new Uint8Array(bytes), () => null);
