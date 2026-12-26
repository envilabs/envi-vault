// The sync server: a post office for locked boxes. It knows how many items someone has and when they changed, and
// nothing about what they are.
//
// Reading takes a sign-in. Changing anything also takes a proof that the device has the vault's key, so someone who only
// got into the Envi account can't replace or delete what is here.
import { person } from "./auth";

export type Env = { DB: D1Database; LIMIT: RateLimit; AUTH_URL: string; AUTH_API_URL: string; ADMIN?: Admin };
/** The Envi admin page, which counts new accounts. It is never told who made one, and only production has it. */
type Admin = { accountCreated(service: "vault"): Promise<void> };

const MOST_ITEMS = 5000;
const MOST_AT_ONCE = 50;
const PAGE = 200;
const LONGEST_ITEM = 33_000;
const LONGEST_BODY = 1_000_000;
const JOIN_LIFE = 10 * 60_000;
const MOST_JOINS = 5;
/** How long a device with the key can stop someone who starts over without it. */
const ERASE_AFTER = 3 * 24 * 60 * 60_000;

class Problem extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}
const wrong = () => new Problem(400, "bad_request");

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const ID = /^[0-9a-f]{32}$/;
const id = (value: unknown) => (typeof value === "string" && ID.test(value) ? value : fail());
const sealed = (value: unknown, longest = LONGEST_ITEM) =>
  typeof value === "string" && value.length > 0 && value.length <= longest && /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : fail();
const whole = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fail());
function fail(): never {
  throw wrong();
}

async function body(request: Request): Promise<Record<string, unknown>> {
  // Counted while reading, because the length a caller claims can be missing or wrong.
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > LONGEST_BODY) throw new Problem(413, "too_large");
    parts.push(part);
  }
  try {
    const value = JSON.parse(await new Blob(parts).text());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw wrong();
}

type Account = { name: string; recovery: string; proof: string; place: number; eraseAt: number | null };

async function fingerprint(proof: unknown): Promise<string> {
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) throw new Problem(403, "no_key");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function account(env: Env, user: string, name?: string): Promise<Account> {
  const found = await env.DB.prepare(`SELECT name, recovery, proof, place, erase_at AS eraseAt FROM accounts WHERE user_id = ?`).bind(user).first<Account>();
  if (!found || (found.eraseAt && found.eraseAt <= Date.now())) throw new Problem(404, "not_set_up");
  // Someone started over on another device. This one must not mix its items in.
  if (name !== undefined && found.name !== name) throw new Problem(409, "started_over");
  return found;
}

/** For everything that changes something. */
async function withKey(env: Env, user: string, name: string, request: Request): Promise<Account> {
  const found = await account(env, user, name);
  // Fingerprints of random keys, so how long comparing takes gives nothing away.
  if ((await fingerprint(request.headers.get("X-Vault-Proof"))) !== found.proof) throw new Problem(403, "no_key");
  return found;
}

// --- accounts ----------------------------------------------------------------------

const eraseAll = (env: Env, user: string) =>
  env.DB.batch(["items", "joins", "accounts"].map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(user)));

async function start(env: Env, user: string, request: Request) {
  const given = await body(request);
  const [name, recovery, proof] = [id(given.name), sealed(given.recovery, 500), await fingerprint(given.proof)];
  const old = await env.DB.prepare(`SELECT 1 FROM accounts WHERE user_id = ? AND erase_at <= ?`).bind(user, Date.now()).first();
  if (old) await eraseAll(env, user);
  const made = await env.DB.prepare(`INSERT INTO accounts (user_id, name, recovery, proof, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(user, name, recovery, proof, Date.now()).run();
  if (!made.meta.changes) throw new Problem(409, "already_set_up");
  await env.ADMIN?.accountCreated("vault").catch(() => console.error("the admin page didn't take an event"));
  return json({}, 201);
}

async function changeRecovery(env: Env, user: string, request: Request) {
  const given = await body(request);
  const { name } = await withKey(env, user, id(given.name), request);
  await env.DB.prepare(`UPDATE accounts SET recovery = ? WHERE user_id = ? AND name = ?`).bind(sealed(given.recovery, 500), user, name).run();
  return json({});
}

/** Deletes everything this person has here: at once with the key, and three days from now without it. */
async function erase(env: Env, user: string, request: Request) {
  const { name, eraseAt } = await account(env, user);
  if (request.headers.has("X-Vault-Proof")) {
    await withKey(env, user, name, request);
    await eraseAll(env, user);
    return json({ eraseAt: null });
  }
  const eraseTime = eraseAt ?? Date.now() + ERASE_AFTER;
  await env.DB.prepare(`UPDATE accounts SET erase_at = ? WHERE user_id = ? AND name = ? AND erase_at IS NULL`).bind(eraseTime, user, name).run();
  return json({ eraseAt: eraseTime });
}

/** A device with the key says no to starting over. */
async function keep(env: Env, user: string, request: Request) {
  const given = await body(request);
  const { name } = await withKey(env, user, id(given.name), request);
  await env.DB.prepare(`UPDATE accounts SET erase_at = NULL WHERE user_id = ? AND name = ?`).bind(user, name).run();
  return json({});
}

// --- items -------------------------------------------------------------------------

type Item = { id: string; version: number; sealed: string; place: number };

async function changesSince(env: Env, user: string, url: URL) {
  const since = whole(Number(url.searchParams.get("since") || fail()));
  const { place, eraseAt } = await account(env, user, id(url.searchParams.get("name")));
  const { results } = await env.DB.prepare(`SELECT id, version, sealed, place FROM items WHERE user_id = ? AND place > ? ORDER BY place LIMIT ?`)
    .bind(user, since, PAGE + 1).all<Item>();
  const more = results.length > PAGE;
  // Items sent together share a place, so a page never stops halfway through one.
  const cut = results.at(-1)?.place;
  const items = more ? results.filter((item) => item.place !== cut) : results;
  return json({ items: items.map(({ id, version, sealed }) => ({ id, version, sealed })), place: more ? items.at(-1)!.place : Math.max(place, cut ?? 0), more, eraseAt });
}

/** Saves each item only if it replaces the version its sender last saw. The rest come back as refused. */
async function save(env: Env, user: string, request: Request) {
  const given = await body(request);
  const name = id(given.name);
  if (!Array.isArray(given.items) || !given.items.length || given.items.length > MOST_AT_ONCE) throw wrong();
  const items = given.items.map((item) => ({ id: id(item?.id), base: whole(item.base), version: whole(item.version), sealed: sealed(item.sealed) }));
  if (items.some((item) => item.version <= item.base) || new Set(items.map((item) => item.id)).size !== items.length) throw wrong();
  await withKey(env, user, name, request);

  const [, ...saved] = await env.DB.batch([
    env.DB.prepare(`UPDATE accounts SET place = place + 1 WHERE user_id = ? AND name = ?`).bind(user, name),
    ...items.map((item) =>
      item.base === 0
        ? env.DB.prepare(
            `INSERT INTO items (user_id, id, version, sealed, place) SELECT a.user_id, ?, ?, ?, a.place FROM accounts a
             WHERE a.user_id = ? AND a.name = ? AND (SELECT count(*) FROM items WHERE user_id = a.user_id) < ${MOST_ITEMS} ON CONFLICT DO NOTHING`,
          ).bind(item.id, item.version, item.sealed, user, name)
        : env.DB.prepare(
            `UPDATE items SET version = ?, sealed = ?, place = a.place FROM accounts a
             WHERE a.user_id = ? AND a.name = ? AND items.user_id = a.user_id AND items.id = ? AND items.version = ?`,
          ).bind(item.version, item.sealed, user, name, item.id, item.base),
    ),
  ]);
  const refused = items.filter((_, index) => !saved[index]!.meta.changes);
  if (refused.some((item) => item.base === 0)) {
    const { count } = (await env.DB.prepare(`SELECT count(*) AS count FROM items WHERE user_id = ?`).bind(user).first<{ count: number }>())!;
    if (count >= MOST_ITEMS) throw new Problem(422, "too_many_items");
  }
  return json({ refused: refused.map((item) => item.id) });
}

// --- new devices -----------------------------------------------------------------

async function join(env: Env, user: string, request: Request) {
  const given = await body(request);
  await account(env, user);
  const now = Date.now();
  await env.DB.prepare(`DELETE FROM joins WHERE user_id = ? AND expires_at <= ?`).bind(user, now).run();
  // The newest request is the one someone is looking at, so it pushes out the oldest.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO joins (user_id, id, proof, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).bind(user, id(given.id), sealed(given.proof, 500), now + JOIN_LIFE),
    env.DB.prepare(`DELETE FROM joins WHERE user_id = ?1 AND id NOT IN (SELECT id FROM joins WHERE user_id = ?1 ORDER BY expires_at DESC LIMIT ${MOST_JOINS})`).bind(user),
  ]);
  return json({}, 201);
}

async function waiting(env: Env, user: string) {
  const { results } = await env.DB.prepare(`SELECT id, proof FROM joins WHERE user_id = ? AND answer IS NULL AND expires_at > ? ORDER BY expires_at DESC`).bind(user, Date.now()).all();
  return json({ joins: results });
}

async function answer(env: Env, user: string, join: string, request: Request) {
  const given = await body(request);
  await withKey(env, user, id(given.name), request);
  const done = await env.DB.prepare(`UPDATE joins SET answer = ? WHERE user_id = ? AND id = ? AND answer IS NULL AND expires_at > ?`)
    .bind(sealed(given.answer, 500), user, join, Date.now()).run();
  if (!done.meta.changes) throw new Problem(404, "expired");
  return json({});
}

/** Asked every few seconds by the new device. It deletes the request once it has the key. */
async function collect(env: Env, user: string, join: string) {
  const found = await env.DB.prepare(`SELECT answer FROM joins WHERE user_id = ? AND id = ? AND expires_at > ?`).bind(user, join, Date.now()).first<{ answer: string | null }>();
  if (!found) throw new Problem(404, "expired");
  return json({ answer: found.answer });
}

async function forget(env: Env, user: string, join: string) {
  await env.DB.prepare(`DELETE FROM joins WHERE user_id = ? AND id = ?`).bind(user, join).run();
  return json({});
}

// --- routes ------------------------------------------------------------------------

async function route(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const routeKey = `${request.method} ${url.pathname}`;
  if (routeKey === "GET /health") {
    await env.DB.prepare(`SELECT 1`).first();
    return json({ ok: true });
  }
  const user = await person(env, request);
  if (!user) throw new Problem(401, "sign_in");
  if (!(await env.LIMIT.limit({ key: user })).success) throw new Problem(429, "slow_down");

  switch (routeKey) {
    case "GET /account": {
      const { name, recovery, eraseAt } = await account(env, user);
      return json({ name, recovery, eraseAt });
    }
    case "POST /account": return start(env, user, request);
    case "PUT /account/recovery": return changeRecovery(env, user, request);
    case "DELETE /account": return erase(env, user, request);
    case "POST /account/keep": return keep(env, user, request);
    case "GET /items": return changesSince(env, user, url);
    case "POST /items": return save(env, user, request);
    case "GET /joins": return waiting(env, user);
    case "POST /joins": return join(env, user, request);
  }
  const joinId = /^\/joins\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];
  if (joinId && request.method === "GET") return collect(env, user, joinId);
  if (joinId && request.method === "PUT") return answer(env, user, joinId, request);
  if (joinId && request.method === "DELETE") return forget(env, user, joinId);
  throw new Problem(404, "not_found");
}

// What the Envi admin page reads, over a private service binding: totals only, never whose. It has no public address,
// because only the default export below answers the internet.
export const Counts = {
  async fetch(_: Request, env: Env): Promise<Response> {
    // The master password's lock is stored like an item, under an id of zeros. Things in the trash can't be told apart.
    return json(await env.DB.prepare(
      `SELECT (SELECT count(*) FROM accounts) AS people, (SELECT count(*) FROM items WHERE id <> ?) AS items`,
    ).bind("0".repeat(32)).first());
  },
};

export default {
  async fetch(request, env) {
    try {
      return await route(env, request);
    } catch (problem) {
      if (problem instanceof Problem) return json({ code: problem.code }, problem.status);
      // Never the request itself: it carries a sign-in.
      console.error(problem instanceof Error ? problem.message : "unknown problem");
      return json({ code: "problem" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
