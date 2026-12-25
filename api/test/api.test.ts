// Runs the real Worker against a throwaway D1 database.
import { beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import worker, { Counts, type Env } from "../src/worker";

const proxy = await getPlatformProxy<Env>({ persist: false, envFiles: [] });
process.on("exit", () => void proxy.dispose());
const env: Env = { DB: proxy.env.DB, LIMIT: { limit: async () => ({ success: !flooded }) }, AUTH_URL: "https://auth.test", AUTH_API_URL: "https://api.auth.test" };
let flooded = false;
const sql = readFileSync("migrations/0001_start.sql", "utf8").replace(/--.*$/gm, "");
for (const s of sql.split(";").map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(s).run();

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
globalThis.fetch = (async (url: string) => {
  expect(url).toBe("https://api.auth.test/keys");
  return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1" }] });
}) as unknown as typeof fetch;

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (sub: string, claims: object = {}, header: object = {}, key = keys.privateKey) => {
  const text = `${part({ alg: "ES256", typ: "at+jwt", kid: "k1", ...header })}.${part({ iss: "https://auth.test", aud: "vault", sub, exp: Date.now() / 1000 + 600, ...claims })}`;
  return `${text}.${sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};

async function go(who: string, method: string, path: string, body?: unknown, bearer = token(who), proof: string | null = PROOF): Promise<Record<string, any>> {
  const response = await (worker.fetch as (r: Request, e: Env) => Promise<Response>)(new Request(`https://api.test${path}`, { method, headers: { Authorization: `Bearer ${bearer}`, ...(proof ? { "X-Vault-Proof": proof } : {}) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env);
  return { status: response.status, ...((await response.json()) as object) };
}

const PROOF = "c".repeat(64);
const NAME = "a".repeat(32);
const ID = (n: number) => n.toString(16).padStart(32, "0");
const item = (n: number, base: number, sealed = "AAAA") => ({ id: ID(n), base, version: base + 1, sealed });
const setUp = (who = "ada", name = NAME) => go(who, "POST", "/account", { name, recovery: "UkVD", proof: PROOF });
const send = (items: object[], who = "ada", name = NAME) => go(who, "POST", "/items", { name, items });
const since = (place: number, who = "ada") => go(who, "GET", `/items?name=${NAME}&since=${place}`);

beforeEach(async () => {
  flooded = false;
  await env.DB.batch(["items", "joins", "accounts"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

test("only a good sign-in for Vault gets in", async () => {
  const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const [head, , signature] = token("ada").split(".");
  const bad = {
    "for another product": token("ada", { aud: "secrets" }), "from elsewhere": token("ada", { iss: "https://evil.test" }),
    "too old": token("ada", { exp: Date.now() / 1000 - 60 }), "no end": token("ada", { exp: undefined }), "nobody": token(""),
    "an ID token": token("ada", {}, { typ: "JWT" }), "unsigned": token("ada", {}, { alg: "none" }), "unknown key": token("ada", {}, { kid: "k2" }),
    "another signer": token("ada", {}, {}, other), "changed": `${head}.${part({ iss: "https://auth.test", aud: "vault", sub: "bob", exp: 9e9 })}.${signature}`,
    "nonsense": "a.b.c", "empty": "",
  };
  for (const [what, bearer] of Object.entries(bad)) expect([what, (await go("ada", "GET", "/account", undefined, bearer)).status]).toEqual([what, 401]);
  expect((await go("ada", "GET", "/account")).status).toBe(404);
});

test("setting up happens once, and starting over makes old devices stop", async () => {
  expect((await setUp()).status).toBe(201);
  expect(await setUp("ada", "b".repeat(32))).toEqual({ status: 409, code: "already_set_up" });
  expect(await go("ada", "GET", "/account")).toEqual({ status: 200, name: NAME, recovery: "UkVD", eraseAt: null });
  expect((await go("ada", "PUT", "/account/recovery", { name: NAME, recovery: "TkVX" })).status).toBe(200);
  expect((await go("ada", "GET", "/account")).recovery).toBe("TkVX");
  await send([item(1, 0)]);

  await setUp("bob");
  await send([item(1, 0)], "bob");
  expect((await go("ada", "DELETE", "/account")).status).toBe(200);
  expect((await since(0)).code).toBe("not_set_up");
  await setUp("ada", "b".repeat(32));
  expect(await since(0)).toEqual({ status: 409, code: "started_over" });
  expect(await send([item(2, 0)])).toEqual({ status: 409, code: "started_over" });
  expect((await since(0, "bob")).items).toHaveLength(1);
});

test("nobody sees or changes someone else's items", async () => {
  await setUp();
  await setUp("bob");
  await send([item(1, 0, "YWRh")]);
  expect((await since(0, "bob")).items).toEqual([]);
  expect((await send([item(1, 1, "Ym9i")], "bob")).refused).toEqual([ID(1)]);
  expect((await send([item(1, 0, "Ym9i")], "bob")).refused).toEqual([]);
  expect((await since(0)).items).toEqual([{ id: ID(1), version: 1, sealed: "YWRh" }]);
});

test("a change is only taken when it replaces what its sender saw", async () => {
  await setUp();
  expect(await send([item(1, 0), item(2, 0)])).toEqual({ status: 200, refused: [] });
  const first = await since(0);
  expect(first).toMatchObject({ place: 1, more: false });
  expect(await send([item(1, 1, "TkVX"), item(2, 0, "TkVX"), item(3, 4)])).toEqual({ status: 200, refused: [ID(2), ID(3)] });
  expect(await since(1)).toEqual({ status: 200, items: [{ id: ID(1), version: 2, sealed: "TkVX" }], place: 2, more: false, eraseAt: null });
  expect(await since(2)).toEqual({ status: 200, items: [], place: 2, more: false, eraseAt: null });
  // Two devices at the same moment: one wins.
  const both = await Promise.all([send([item(1, 2, "QQ==")]), send([item(1, 2, "Qg==")])]);
  expect(both.map((r) => r.refused.length).sort()).toEqual([0, 1]);
});

test("a long list comes in pages, with nothing missing", async () => {
  await setUp();
  for (let batch = 0; batch < 9; batch++) await send(Array.from({ length: 50 }, (_, n) => item(batch * 50 + n, 0)));
  const seen = new Set<string>();
  let place = 0, pages = 0, more = true;
  while (more) {
    const page = await since(place);
    page.items.forEach((i: { id: string }) => seen.add(i.id));
    ({ place, more } = page);
    pages++;
  }
  expect([seen.size, pages]).toEqual([450, 3]);
});

test("a new device is let in once", async () => {
  expect((await go("ada", "POST", "/joins", { id: ID(1), proof: "UFJPT0Y=" })).code).toBe("not_set_up");
  await setUp();
  expect((await go("ada", "POST", "/joins", { id: ID(1), proof: "UFJPT0Y=" })).status).toBe(201);
  expect((await go("ada", "GET", `/joins/${ID(1)}`)).answer).toBe(null);
  expect((await go("bob", "GET", `/joins/${ID(1)}`)).status).toBe(404);
  expect((await go("ada", "GET", "/joins")).joins).toEqual([{ id: ID(1), proof: "UFJPT0Y=" }]);
  expect((await go("ada", "PUT", `/joins/${ID(1)}`, { name: NAME, answer: "QU5T" })).status).toBe(200);
  expect((await go("ada", "PUT", `/joins/${ID(1)}`, { name: NAME, answer: "RVZJTA==" })).code).toBe("expired");
  expect((await go("ada", "GET", "/joins")).joins).toEqual([]);
  expect((await go("ada", "GET", `/joins/${ID(1)}`)).answer).toBe("QU5T");
  await go("ada", "DELETE", `/joins/${ID(1)}`);
  expect((await go("ada", "GET", `/joins/${ID(1)}`)).code).toBe("expired");
});

test("requests to join run out, and pile up no higher than five", async () => {
  await setUp();
  for (let n = 1; n <= 7; n++) {
    await go("ada", "POST", "/joins", { id: ID(n), proof: "QQ==" });
    await env.DB.prepare(`UPDATE joins SET expires_at = expires_at - 1000 WHERE id < ?`).bind(ID(n)).run();
  }
  expect((await go("ada", "GET", "/joins")).joins.map((j: { id: string }) => j.id)).toEqual([7, 6, 5, 4, 3].map(ID));
  await env.DB.prepare(`UPDATE joins SET expires_at = 1`).run();
  expect((await go("ada", "GET", "/joins")).joins).toEqual([]);
  expect((await go("ada", "GET", `/joins/${ID(7)}`)).code).toBe("expired");
  expect((await go("ada", "PUT", `/joins/${ID(7)}`, { name: NAME, answer: "QQ==" })).code).toBe("expired");
});

test("bad requests change nothing", async () => {
  await setUp();
  const good = item(1, 0);
  const bad: unknown[] = [
    [], "x", null, [null], [good, good], Array.from({ length: 51 }, (_, n) => item(n, 0)),
    [{ ...good, id: "../../x" }], [{ ...good, id: ID(1).toUpperCase().replace("0", "A") }], [{ ...good, version: 0 }], [{ ...good, version: 1.5 }],
    [{ ...good, base: -1 }], [{ ...good, version: "1" }], [{ ...good, sealed: "" }], [{ ...good, sealed: "not base64!" }], [{ ...good, sealed: "A".repeat(33_001) }],
  ];
  for (const items of bad) expect([items, (await go("ada", "POST", "/items", { name: NAME, items })).status]).toEqual([items, 400]);
  for (const body of ["", "[]", "null", "{", '"x"']) expect((await go("ada", "POST", "/items", body)).status).toBe(400);
  expect((await go("ada", "POST", "/items", `{"x":"${"a".repeat(1_000_001)}"}`)).code).toBe("too_large");
  for (const q of ["", `name=${NAME}`, `name=${NAME}&since=-1`, `name=${NAME}&since=x`, "name=x&since=0"]) expect((await go("ada", "GET", `/items?${q}`)).status).toBe(400);
  expect((await go("ada", "GET", "/nothing")).status).toBe(404);
  expect((await since(0)).items).toEqual([]);
  flooded = true;
  expect((await since(0)).status).toBe(429);
});

test("without the vault's key, nobody changes or deletes anything", async () => {
  await setUp();
  await send([item(1, 0)]);
  await go("ada", "POST", "/joins", { id: ID(1), proof: "QQ==" });
  for (const proof of [null, "d".repeat(64), "", "C".repeat(64)]) {
    const tries = [["POST", "/items", { name: NAME, items: [item(1, 1)] }], ["PUT", "/account/recovery", { name: NAME, recovery: "TkVX" }], ["PUT", `/joins/${ID(1)}`, { name: NAME, answer: "QQ==" }], ["POST", "/account/keep", { name: NAME }]] as const;
    for (const [method, path, body] of tries) expect([path, await go("ada", method, path, body, undefined, proof)]).toEqual([path, { status: 403, code: "no_key" }]);
  }
  expect((await go("ada", "DELETE", "/account", undefined, undefined, "d".repeat(64))).code).toBe("no_key");
  expect((await go("bob", "POST", "/account", { name: NAME, recovery: "UkVD" }, undefined, null)).status).toBe(403);
  expect((await since(0)).items[0].version).toBe(1);
});

test("starting over without the key waits three days, and a device with the key can stop it", async () => {
  await setUp();
  await send([item(1, 0)]);
  const { eraseAt } = await go("ada", "DELETE", "/account", undefined, undefined, null);
  expect(eraseAt / 1000 - Date.now() / 1000).toBeCloseTo(3 * 86400, -2);
  expect((await go("ada", "DELETE", "/account", undefined, undefined, null)).eraseAt).toBe(eraseAt); // Asking again gains no time.
  expect((await setUp("ada", "b".repeat(32))).code).toBe("already_set_up");
  expect((await since(0)).eraseAt).toBe(eraseAt);
  expect((await go("ada", "POST", "/account/keep", { name: NAME })).status).toBe(200);
  expect(await since(0)).toMatchObject({ eraseAt: null, items: [{ id: ID(1) }] });

  await go("ada", "DELETE", "/account", undefined, undefined, null);
  await env.DB.prepare(`UPDATE accounts SET erase_at = 1`).run();
  expect((await go("ada", "GET", "/account")).code).toBe("not_set_up");
  expect((await go("ada", "POST", "/account/keep", { name: NAME })).code).toBe("not_set_up");
  expect((await setUp("ada", "b".repeat(32))).status).toBe(201);
  expect((await go("ada", "GET", `/items?name=${"b".repeat(32)}&since=0`)).items).toEqual([]);
});

test("the admin page gets totals, and the public address never does", async () => {
  await setUp("ada");
  await setUp("bob", "b".repeat(32));
  await send([item(0, 0), item(1, 0), item(2, 0)]); // id 0 is the master password's lock
  const answer = await Counts.fetch(new Request("https://counts/"), env);
  expect(await answer.json()).toEqual({ people: 2, items: 2 });
  expect((await go("ada", "GET", "/counts")).status).toBe(404);
});
