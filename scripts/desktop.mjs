import { build } from "esbuild";
import { copyFile } from "node:fs/promises";
await build({
  entryPoints: ["desktop/main.ts", "desktop/worker.ts"],
  platform: "node",
  bundle: true,
  minify: true,
  external: ["electron"],
  format: "cjs",
  outdir: "build",
  outExtension: { ".js": ".cjs" },
  target: "node24",
});
await copyFile("desktop/preload.cjs", "build/preload.cjs");
