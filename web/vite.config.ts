import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const file = (path: string) => new URL(path, import.meta.url).pathname;
const { version } = JSON.parse(readFileSync(file("package.json"), "utf8")) as { version: string };

/** Writes the service worker with the name of every file the app needs to open offline. */
const offline = (): Plugin => ({
  name: "offline",
  writeBundle({ dir }) {
    const files = (readdirSync(dir!, { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile() && !["_headers", "sw.js"].includes(f.name)).map((f) => join(f.parentPath, f.name)).sort();
    const hash = createHash("sha256");
    files.forEach((f) => hash.update(readFileSync(f)));
    // Latin letters are enough offline; the rest load when a name needs them.
    const names = files.map((f) => f.slice(dir!.length)).filter((f) => !/inter-(?!latin-wght)/.test(f)).map((f) => (f === "/index.html" ? "/" : f));
    const text = readFileSync(file("src/sw.js"), "utf8").replace('"__NAME__"', JSON.stringify(hash.digest("hex").slice(0, 16))).replace("__FILES__", JSON.stringify(names));
    this.fs.writeFile(join(dir!, "sw.js"), text);
  },
});

export default defineConfig({
  plugins: [react(), offline()],
  define: { __VERSION__: JSON.stringify(version) },
  build: { target: "es2022", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  worker: { format: "es" },
});
