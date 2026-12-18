// Creates langfuse/.env (random passwords for Langfuse's containers, the
// project keys, and your Langfuse sign-in) and adds the keys the app needs
// to .env.local. Safe to run again: existing values are kept.
//
//   npm run langfuse:setup
//   docker compose -f langfuse/docker-compose.yml up -d

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const langfuseEnv = resolve(root, "langfuse/.env");
const appEnv = resolve(root, ".env.local");

const hex = (bytes) => randomBytes(bytes).toString("hex");

function readEnv(file) {
  if (!existsSync(file)) return {};
  const values = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

const existing = readEnv(langfuseEnv);
const wanted = {
  POSTGRES_PASSWORD: hex(16),
  CLICKHOUSE_PASSWORD: hex(16),
  REDIS_AUTH: hex(16),
  MINIO_ROOT_PASSWORD: hex(16),
  SALT: hex(16),
  ENCRYPTION_KEY: hex(32),
  NEXTAUTH_SECRET: hex(32),
  LANGFUSE_INIT_PROJECT_PUBLIC_KEY: `pk-lf-${hex(16)}`,
  LANGFUSE_INIT_PROJECT_SECRET_KEY: `sk-lf-${hex(16)}`,
  LANGFUSE_INIT_USER_EMAIL: "admin@example.com",
  LANGFUSE_INIT_USER_PASSWORD: hex(12),
};
const added = Object.keys(wanted).filter((key) => !existing[key]);
if (added.length) {
  const lines = added.map((key) => `${key}=${wanted[key]}`);
  const header = existsSync(langfuseEnv) ? "" : "# Langfuse's passwords and keys, made by scripts/langfuse-setup.mjs. Keep private.\n";
  appendFileSync(langfuseEnv, `${header}${lines.join("\n")}\n`);
}
const env = readEnv(langfuseEnv);

const app = readEnv(appEnv);
const forApp = {
  LANGFUSE_PUBLIC_KEY: env.LANGFUSE_INIT_PROJECT_PUBLIC_KEY,
  LANGFUSE_SECRET_KEY: env.LANGFUSE_INIT_PROJECT_SECRET_KEY,
  // From the app's container; outside Docker the app uses 127.0.0.1 instead.
  LANGFUSE_BASE_URL: "http://host.docker.internal:3100",
};
const appAdded = Object.keys(forApp).filter((key) => !app[key]);
if (appAdded.length) {
  appendFileSync(appEnv, `\n# Tracing with Langfuse (langfuse/docker-compose.yml)\n${appAdded.map((k) => `${k}=${forApp[k]}`).join("\n")}\n`);
}

console.log(added.length ? `langfuse/.env: added ${added.length} value(s).` : "langfuse/.env: already complete.");
console.log(appAdded.length ? `.env.local: added ${appAdded.join(", ")}.` : ".env.local: Langfuse keys already set.");
console.log(`Sign in at http://localhost:3100 as ${env.LANGFUSE_INIT_USER_EMAIL}; the password is LANGFUSE_INIT_USER_PASSWORD in langfuse/.env.`);
