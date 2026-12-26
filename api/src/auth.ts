// Checks sign-ins. Envi Auth signs them; its public keys are enough to check them here.
import type { Env } from "./worker";

type Jwk = JsonWebKey & { kid: string };
const text = new TextEncoder();
const HOUR = 3_600_000;
const SKEW = 30; // seconds

let known: { from: string; at: number; keys: Jwk[] } | undefined;

async function publicKey(env: Env, kid: string): Promise<Jwk | undefined> {
  const find = () => known?.keys.find((key) => key.kid === kid);
  const fresh = known?.from === env.AUTH_API_URL && Date.now() - known.at < HOUR;
  const cached = fresh ? find() : undefined;
  if (cached) return cached;
  // A new key may have been added since. Ask for unknown ones at most every ten seconds, so made-up keys can't
  // turn into a flood.
  if (fresh && Date.now() - known!.at < 10_000) return undefined;
  const response = await fetch(`${env.AUTH_API_URL}/keys`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Envi Auth answered ${response.status} for its keys`);
  known = { from: env.AUTH_API_URL, at: Date.now(), keys: ((await response.json()) as { keys: Jwk[] }).keys };
  return find();
}

const decodePart = (part: string) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
const readPart = (part: string) => JSON.parse(new TextDecoder().decode(decodePart(part)));

/** Whose sign-in this is, or null when it isn't a good one for Vault. */
export async function person(env: Env, request: Request): Promise<string | null> {
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  const [head, body, signature, extra] = token?.split(".") ?? [];
  if (!head || !body || !signature || extra !== undefined) return null;
  let header, claims, signed;
  try {
    [header, claims, signed] = [readPart(head), readPart(body), decodePart(signature)];
  } catch {
    return null;
  }
  if (header?.alg !== "ES256" || header.typ !== "at+jwt" || typeof header.kid !== "string") return null;
  const jwk = await publicKey(env, header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signed, text.encode(`${head}.${body}`)))) return null;
  const good = claims.iss === env.AUTH_URL && claims.aud === "vault" && claims.exp > Date.now() / 1000 - SKEW;
  return good && typeof claims.sub === "string" && claims.sub ? claims.sub : null;
}
