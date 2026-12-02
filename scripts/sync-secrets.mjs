// Copies secrets from environment variables to where the Worker can use them, WITHOUT printing values.
//   node scripts/sync-secrets.mjs dev    -> writes .dev.vars (gitignored) for `wrangler dev`
//   node scripts/sync-secrets.mjs prod   -> runs `wrangler secret put NAME` for each set variable
// The list of names comes from .dev.vars.example. Missing variables are skipped and reported.
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const mode = process.argv[2];
if (mode !== "dev" && mode !== "prod") {
  console.error("Usage: node scripts/sync-secrets.mjs <dev|prod>");
  process.exit(1);
}

const names = readFileSync(".dev.vars.example", "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => line.split("=")[0]);

const present = names.filter((n) => process.env[n]);
const missing = names.filter((n) => !process.env[n]);

if (mode === "dev") {
  const body = present.map((n) => `${n}=${JSON.stringify(process.env[n])}`).join("\n");
  writeFileSync(".dev.vars", body + "\n", { mode: 0o600 });
  console.log(
    `Wrote .dev.vars with ${present.length} variable(s): ${present.join(", ") || "none"}`,
  );
} else {
  for (const n of present) {
    // The value goes through stdin, so it never appears in the command line or logs.
    const r = spawnSync("npx", ["wrangler", "secret", "put", n], {
      input: process.env[n],
      stdio: ["pipe", "ignore", "inherit"],
    });
    console.log(`${r.status === 0 ? "✓" : "✗"} ${n}`);
    if (r.status !== 0) process.exitCode = 1;
  }
}
if (missing.length) console.log(`Not set yet (skipped): ${missing.join(", ")}`);
