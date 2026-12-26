// The list of files in a release, signed. It is published in the repository, which our web server can't change.
//
//   bun scripts/release.ts keys    makes the signing key, once. The private half never goes into the repository
//   bun scripts/release.ts sign    writes release/latest.json for what is in dist/
//   bun scripts/release.ts check   compares dist/ with that list, for anyone who built it themselves
//   bun scripts/release.ts watch   compares the live website with that list. A GitHub Action runs it every hour
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const dist = resolve(root, "web", process.env.DIST ?? "dist");
const list = join(root, "release/latest.json");
const publicKey = join(root, "release/key.pub");
const privateKey = process.env.VAULT_RELEASE_KEY ?? join(homedir(), ".envi/vault-release.pem");
const site = "https://vault.envisecrets.com";

type Release = { version: string; rust: string; rules: string; files: Record<string, string> };

const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
/** The rules the browser follows for every page. They matter as much as the files. */
const rules = () => /Content-Security-Policy: (.*)/.exec(readFileSync(join(dist, "_headers"), "utf8"))![1]!.trim();

function built(): Release {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name !== "_headers")
    .map((entry) => join(entry.parentPath, entry.name)).sort();
  return {
    version: JSON.parse(readFileSync(join(root, "web/package.json"), "utf8")).version,
    rust: /channel = "(.+)"/.exec(readFileSync(join(root, "rust-toolchain.toml"), "utf8"))![1]!,
    rules: rules(),
    files: Object.fromEntries(files.map((file) => [file.slice(dist.length).replace("/index.html", "/"), hash(readFileSync(file))])),
  };
}

function signed(): Release {
  const { release, signature } = JSON.parse(readFileSync(list, "utf8")) as { release: Release; signature: string };
  if (!verify(null, Buffer.from(JSON.stringify(release)), createPublicKey(readFileSync(publicKey)), Buffer.from(signature, "base64")))
    throw new Error("The list's signature is wrong. Somebody changed it.");
  return release;
}

function differences(found: Record<string, string>, wanted: Record<string, string>) {
  return [...new Set([...Object.keys(found), ...Object.keys(wanted)])].filter((path) => found[path] !== wanted[path]);
}

/** Problems with the live website, if any. */
async function look(release: Release): Promise<string[]> {
  const problems: string[] = [];
  const get = (path: string) => fetch(site + path, { headers: { "Cache-Control": "no-cache" }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  await Promise.all(Object.entries(release.files).map(async ([path, wanted]) => {
    const reply = await get(path);
    if (!reply.ok) problems.push(`${path} answered ${reply.status}`);
    else if (hash(new Uint8Array(await reply.arrayBuffer())) !== wanted) problems.push(`${path} is not the file we signed`);
    if (reply.headers.get("Content-Security-Policy") !== release.rules) problems.push(`${path} has other rules`);
  }));
  return problems;
}

const command = process.argv[2];
if (command === "keys") {
  if (existsSync(privateKey) || existsSync(publicKey)) throw new Error("There is a key already.");
  const made = generateKeyPairSync("ed25519");
  mkdirSync(dirname(privateKey), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(publicKey), { recursive: true });
  writeFileSync(privateKey, made.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  writeFileSync(publicKey, made.publicKey.export({ format: "pem", type: "spki" }));
  console.log(`Private key: ${privateKey}. Keep a copy somewhere safe, off this computer.`);
} else if (command === "sign") {
  const release = built();
  const signature = sign(null, Buffer.from(JSON.stringify(release)), readFileSync(privateKey, "utf8")).toString("base64");
  writeFileSync(list, `${JSON.stringify({ release, signature }, null, 2)}\n`);
  signed();
  console.log(`Signed ${Object.keys(release.files).length} files of version ${release.version}.`);
} else if (command === "check") {
  const [mine, theirs] = [built(), signed()];
  const other = differences(mine.files, theirs.files);
  if (mine.rules !== theirs.rules) other.push("the rules in _headers");
  if (other.length) throw new Error(`These differ from the signed release ${theirs.version}: ${other.join(", ")}`);
  console.log(`The same as the signed release ${theirs.version}.`);
} else if (command === "watch") {
  const release = signed();
  // A new version may be on its way out. A real problem is still there after a few minutes.
  for (let round = 1; ; round++) {
    const problems = await look(release).catch((problem) => [String(problem)]);
    if (!problems.length) break;
    if (round === 4) throw new Error(`${site} is not version ${release.version}:\n${problems.join("\n")}`);
    await new Promise((done) => setTimeout(done, 90_000));
  }
  console.log(`${site} is exactly version ${release.version}.`);
} else throw new Error("Use keys, sign, check or watch.");
