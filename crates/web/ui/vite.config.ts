import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";

const OFFLINE_SHARED = /\.(svg|webmanifest)$/;
const OFFLINE_ASSETS = /\.(js|css)$|-latin-(wght|400)-.*\.woff2$/;

function offlineShell(): Plugin {
  return {
    name: "offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const built = Object.keys(bundle).filter((name) => OFFLINE_ASSETS.test(name));
      const shared = readdirSync("public").filter((name) => OFFLINE_SHARED.test(name));
      const source = readFileSync("sw.js", "utf8");
      const hash = createHash("sha256").update(source).update(readFileSync("index.html")).update(built.join());
      for (const name of shared) hash.update(readFileSync(`public/${name}`));
      const files = ["/", ...built.map((name) => `/${name}`), ...shared.map((name) => `/${name}`)];
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: source
          .replace("__VERSION__", hash.digest("hex").slice(0, 12))
          .replace("__FILES__", JSON.stringify(files)),
      });
    },
  };
}

export default defineConfig({
  plugins: [preact(), offlineShell()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
