// Builds the Rust core for browsers into src/core/. It needs a Rust from rustup.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const out = resolve(import.meta.dir, "../src/core");
const run = async (command: string[], env = {}) => {
  if (await Bun.spawn(command, { cwd: root, stdout: "inherit", stderr: "inherit", env: { ...process.env, ...env } }).exited) process.exit(1);
};
const ask = (...command: string[]) => Bun.spawnSync(command, { cwd: root }).stdout.toString().trim();

// rust-toolchain.toml says which version. The same one gives everyone on the same system the same file.
const rustc = ask("rustup", "which", "rustc");
if (!rustc) throw new Error("Install Rust with rustup first: https://rustup.rs");
await run(["rustup", "target", "add", "wasm32-unknown-unknown"]);
const bin = join(rustc, "..");
const sysroot = ask(rustc, "--print", "sysroot");

// The tool has to be exactly the version of the library.
const version = /name = "wasm-bindgen"\nversion = "(.+)"/.exec(await Bun.file(join(root, "Cargo.lock")).text())![1]!;
const tool = join(root, "target/tools/bin/wasm-bindgen");
if (!existsSync(tool) || !ask(tool, "--version").endsWith(version)) {
  await run(["cargo", "install", "wasm-bindgen-cli", "--version", version, "--root", "target/tools", "--locked"]);
}

await run([join(bin, "cargo"), "build", "--locked", "--profile", "web", "--target", "wasm32-unknown-unknown", "-p", "vault-web"], {
  PATH: `${bin}:${process.env.PATH}`,
  // Otherwise the file has this computer's folder names in it.
  RUSTFLAGS: [[root, "vault"], [process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "cargo"], [sysroot, "rust"]].map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join(" "),
  // The linker looks for LLVM beside itself and doesn't find it there on a Mac.
  ...(process.platform === "darwin" ? { DYLD_FALLBACK_LIBRARY_PATH: join(sysroot, "lib") } : {}),
});
await run([tool, "--target", "web", "--out-dir", out, "--omit-default-module-path", join(root, "target/wasm32-unknown-unknown/web/vault_web.wasm")]);
// Only what every browser with passkeys and home screen apps understands. Never --all-features: that writes files no
// browser can open yet.
const FEATURES = ["bulk-memory", "bulk-memory-opt", "nontrapping-float-to-int", "sign-ext", "mutable-globals", "reference-types", "multivalue"].map((feature) => `--enable-${feature}`);
const wasm = join(out, "vault_web_bg.wasm");
await run(["bun", resolve(import.meta.dir, "../node_modules/.bin/wasm-opt"), "-O2", ...FEATURES, wasm, "-o", wasm]);
console.log(`Core: ${Math.round(Bun.file(wasm).size / 1000)} KB, ${Math.round(Bun.gzipSync(await Bun.file(wasm).bytes()).length / 1000)} KB packed`);
