import { build } from "esbuild";
import fs from "node:fs";

fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist/public", { recursive: true });

await build({
  entryPoints: ["backend/src/server.ts"], outfile: "dist/server.mjs", bundle: true, platform: "node", format: "esm",
  target: "node22", external: ["node:*"], logLevel: "info",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await build({
  entryPoints: ["frontend/src/main.tsx"], outfile: "dist/public/app.js", bundle: true, platform: "browser", format: "iife",
  target: "es2020", jsx: "automatic", minify: true, sourcemap: false, logLevel: "info",
  define: { "process.env.NODE_ENV": '"production"' },
});
fs.copyFileSync("frontend/src/styles.css", "dist/public/styles.css");
fs.copyFileSync("frontend/index.html", "dist/public/index.html");
console.log("Build complete -> dist/");
