// Everything the web app needs, on this computer: a small stand-in for Envi Auth, the real sync server with an empty
// database, and the built web app. Playwright starts it.
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const AUTH = 8893, API = 8894, WEB = 8895;
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (typ: string, name: string, more = {}) => {
  const text = `${part({ alg: "ES256", typ, kid: "k" })}.${part({ iss: `http://127.0.0.1:${AUTH}`, aud: "vault", sub: name, email: `${name}@example.com`, username: name, exp: Date.now() / 1000 + 600, ...more })}`;
  return `${text}.${sign("sha256", Buffer.from(text), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};

// Whoever the cookie `person` names is signed in. A refresh token works once, as with the real one.
const live = new Map<string, string>();
Bun.serve({
  port: AUTH, hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/keys") return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k" }] });
    if (url.pathname === "/authorize") {
      const name = /person=(\w+)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? "nobody";
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("state", url.searchParams.get("state")!);
      back.searchParams.set("code", [name, url.searchParams.get("nonce"), url.searchParams.get("code_challenge")].join("."));
      return Response.redirect(back.toString());
    }
    const form = new URLSearchParams(await request.text());
    if (url.pathname === "/revoke") return Response.json({ ok: live.delete(form.get("token")!) });
    let name, nonce;
    if (form.get("grant_type") === "authorization_code") {
      let challenge;
      [name, nonce, challenge] = form.get("code")!.split(".");
      if (new Bun.CryptoHasher("sha256").update(form.get("code_verifier")!).digest("base64url") !== challenge) name = undefined;
    } else {
      const given = form.get("refresh_token")!;
      name = live.get(given);
      live.delete(given);
    }
    if (!name) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const next = crypto.randomUUID();
    live.set(next, name);
    return Response.json({ access_token: token("at+jwt", name), refresh_token: next, expires_in: 600, ...(nonce ? { id_token: token("JWT", name, { nonce }) } : {}) });
  },
});

const folder = mkdtempSync(join(tmpdir(), "envi-vault-"));
const root = resolve(import.meta.dir, "../..");
const address = `http://127.0.0.1:${AUTH}`;
const vars = ["--var", `AUTH_URL:${address}`, "--var", `AUTH_API_URL:${address}`, "--ip", "127.0.0.1", "--show-interactive-dev-session=false"];
const run = (place: string, ...args: string[]) => spawn("bunx", ["wrangler", ...args], { cwd: join(root, place), stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, CI: "1" } });

await new Promise((done) => run("api", "d1", "migrations", "apply", "DB", "--local", "--persist-to", folder).on("exit", done));
const servers = [
  run("api", "dev", "--port", String(API), "--persist-to", folder, "--inspector-port", "9341", ...vars),
  run("web", "dev", "--port", String(WEB), "--persist-to", join(folder, "web"), "--inspector-port", "9342", ...vars, "--var", `API_URL:http://127.0.0.1:${API}`),
];
const stop = () => {
  servers.forEach((s) => s.kill());
  rmSync(folder, { recursive: true, force: true });
  process.exit();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
