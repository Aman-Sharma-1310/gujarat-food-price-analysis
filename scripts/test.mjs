import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import fs from "node:fs";

fs.mkdirSync("dist-test", { recursive: true });
await build({ entryPoints: ["tests/api.test.ts"], outfile: "dist-test/api.test.mjs", bundle: true, platform: "node", format: "esm", target: "node22", external: ["node:*"], logLevel: "error", sourcemap: false,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, supported: { "top-level-await": true } });
const r = spawnSync(process.execPath, ["--no-warnings", "--test", "dist-test/api.test.mjs"], { stdio: "inherit", env: { ...process.env, APP_ROOT: process.cwd() } });
fs.rmSync("dist-test", { recursive: true, force: true });
process.exit(r.status ?? 1);
