// The small server behind the web app. It signs people in with Envi Auth and passes locked items on to the sync
// server. What people keep, and the keys that open it, never come here.
//
// The long-lived sign-in is in a cookie that the page can't read. The page only gets a token that works for ten
// minutes.
export type Env = { ASSETS: Fetcher; AUTH_URL: string; AUTH_API_URL: string; API_URL: string };

const CLIENT = "vault";
const SIGN_IN = "__Host-sign-in";
const ATTEMPT = "__Host-attempt";
const HOUR = 3600;
const HALF_YEAR = 180 * 24 * HOUR;

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const cookie = (name: string, value: string, life: number) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${life}`;
const readCookie = (request: Request, name: string) =>
  request.headers.get("Cookie")?.split(/; */).find((cookie) => cookie.startsWith(`${name}=`))?.slice(name.length + 1) || null;

function respond(status: number, headers: Record<string, string>, cookies: string[], body: string | null) {
  const all = new Headers({ "Cache-Control": "no-store", ...headers });
  cookies.forEach((cookie) => all.append("Set-Cookie", cookie));
  return new Response(body, { status, headers: all });
}
const reply = (status: number, body: unknown, cookies: string[] = []) =>
  respond(status, { "Content-Type": "application/json" }, cookies, JSON.stringify(body));
const goTo = (place: string, cookies: string[]) =>
  respond(302, { Location: place, "Referrer-Policy": "no-referrer" }, cookies, null);

type Tokens = { access_token: string; refresh_token: string; expires_in: number; id_token?: string };
type Claims = { iss: string; aud: string; exp: number; sub: string; email: string; username: string | null; nonce?: string };

/** Asks Envi Auth. Null means it said no. It throws when Envi Auth can't be reached. */
async function auth(env: Env, path: string, form: Record<string, string>): Promise<Tokens | null> {
  const response = await fetch(env.AUTH_API_URL + path, { method: "POST", body: new URLSearchParams({ client_id: CLIENT, ...form }), signal: AbortSignal.timeout(15_000) });
  if (response.status >= 500 || response.status === 429) throw new Error(`Envi Auth answered ${response.status}`);
  return response.ok ? response.json() : null;
}

/** What a token says. It came straight from Envi Auth, so its signature needs no check here. */
function claims(env: Env, token: string): Claims | null {
  try {
    const bytes = Uint8Array.from(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
    const said = JSON.parse(new TextDecoder().decode(bytes)) as Claims;
    return said.iss === env.AUTH_URL && said.aud === CLIENT && said.exp > Date.now() / 1000 && said.sub ? said : null;
  } catch {
    return null;
  }
}

async function startSignIn(env: Env, url: URL) {
  const attempt = { state: random(), nonce: random(), verifier: random() };
  const fingerprint = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(attempt.verifier)));
  const query = new URLSearchParams({
    client_id: CLIENT, redirect_uri: `${url.origin}/callback`, response_type: "code", state: attempt.state, nonce: attempt.nonce,
    code_challenge: base64url(fingerprint), code_challenge_method: "S256",
  });
  // An hour, because making an account includes waiting for an email.
  return goTo(`${env.AUTH_URL}/authorize?${query}`, [cookie(ATTEMPT, Object.values(attempt).join("."), HOUR)]);
}

async function finishSignIn(env: Env, request: Request, url: URL) {
  const done = cookie(ATTEMPT, "", 0);
  const failed = () => goTo("/?sign-in=failed", [done]);
  const [state, nonce, verifier] = readCookie(request, ATTEMPT)?.split(".") ?? [];
  const code = url.searchParams.get("code");
  if (!state || !nonce || !verifier || !code || url.searchParams.get("state") !== state) return failed();
  const tokens = await auth(env, "/token", { grant_type: "authorization_code", code, redirect_uri: `${url.origin}/callback`, code_verifier: verifier }).catch(() => null);
  if (!tokens?.id_token || claims(env, tokens.id_token)?.nonce !== nonce) return failed();
  // This sign-in takes the place of the one this browser had.
  const old = readCookie(request, SIGN_IN);
  if (old) await auth(env, "/revoke", { token: old }).catch(() => null);
  return goTo("/", [done, cookie(SIGN_IN, tokens.refresh_token, HALF_YEAR)]);
}

/** Swaps the cookie for a short-lived token. Envi Auth gives a new cookie value each time. */
async function session(env: Env, request: Request) {
  const token = readCookie(request, SIGN_IN);
  const tokens = token && (await auth(env, "/token", { grant_type: "refresh_token", refresh_token: token }));
  const person = tokens && claims(env, tokens.access_token);
  if (!tokens || !person) return reply(401, { code: "sign_in" }, token ? [cookie(SIGN_IN, "", 0)] : []);
  return reply(200, {
    token: tokens.access_token, seconds: tokens.expires_in, person: { id: person.sub, email: person.email, username: person.username ?? null },
  }, [cookie(SIGN_IN, tokens.refresh_token, HALF_YEAR)]);
}

async function signOut(env: Env, request: Request) {
  const token = readCookie(request, SIGN_IN);
  if (token) await auth(env, "/revoke", { token }).catch(() => null);
  return reply(200, {}, [cookie(SIGN_IN, "", 0)]);
}

/** Everything under /api goes to the sync server as it is, without cookies. */
function forward(env: Env, request: Request, url: URL) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const name of ["Authorization", "X-Vault-Proof"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return fetch(env.API_URL + url.pathname.slice("/api".length) + url.search, { method: request.method, headers, body: request.body, redirect: "manual" });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) return await forward(env, request, url);
      if (url.pathname === "/sign-in" && request.method === "GET") return await startSignIn(env, url);
      if (url.pathname === "/callback" && request.method === "GET") return await finishSignIn(env, request, url);
      if (url.pathname === "/session") {
        // Other pages under envisecrets.com could make the browser send this cookie, so only our own page may ask.
        if (request.headers.get("Origin") !== url.origin) return reply(403, { code: "forbidden" });
        if (request.method === "POST") return await session(env, request);
        if (request.method === "DELETE") return await signOut(env, request);
      }
      return reply(404, { code: "not_found" });
    } catch (problem) {
      // Never the request itself: it carries a sign-in.
      console.error(problem instanceof Error ? problem.message : "unknown problem");
      return reply(502, { code: "problem" });
    }
  },
} satisfies ExportedHandler<Env>;
