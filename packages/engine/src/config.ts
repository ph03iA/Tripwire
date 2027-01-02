import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Analyst, analystIn } from "./live/analysts.js";
import { type Mode, MODES } from "./runner/modes.js";

/** The repo-root .env, git-ignored. */
export const ENV_FILE = fileURLToPath(new URL("../../../.env", import.meta.url));
export const USER_AGENT = "tripwire/0.1.0"; // Meko's WAF rejects requests without a User-Agent

export type MekoConfig = { apiKey: string; mcpUrl: URL; apiUrl: URL; userAgent: string };

export class ConfigError extends Error {
  override name = "ConfigError";
}

const KEY = /^mko_tkn_\S+$/;

/** Meko settings, read once. A bad value fails with the variable's name and never its value (engineering spec §6). */
export function mekoConfig(env: Record<string, string | undefined> = loadEnv()): MekoConfig {
  const apiKey = env.MEKO_API_KEY?.trim();
  if (!apiKey) throw new ConfigError("MEKO_API_KEY is missing: add it to .env (Meko portal, Settings > API Keys)");
  if (!KEY.test(apiKey)) throw new ConfigError("MEKO_API_KEY doesn't look like a Meko key: it should start with mko_tkn_");
  return {
    apiKey,
    mcpUrl: httpsUrl(env, "MEKO_MCP_URL", "https://mcp.mekodata.ai/mcp"),
    apiUrl: httpsUrl(env, "MEKO_API_URL", "https://api.mekodata.ai/api/v1"),
    userAgent: USER_AGENT,
  };
}

/**
 * The signals datapack's own Postgres (AMP), where a live run files its decisions (PRD R9). It's reached over the internet
 * with a password, so the server's certificate is always checked, whatever the address says.
 */
export function mekoDatabase(env: Record<string, string | undefined> = loadEnv()): string {
  const address = env.MEKO_DATABASE_URL?.trim();
  if (!address) throw new ConfigError("MEKO_DATABASE_URL is missing: add the datapack's Postgres address to .env");
  if (!isPostgres(address)) throw new ConfigError("MEKO_DATABASE_URL must be a postgres:// URL");
  const url = new URL(address);
  url.searchParams.set("sslmode", "verify-full");
  return url.href;
}

/** A free LLM provider key (GROQ_API_KEY, GEMINI_API_KEY), read when first needed. Fails with the variable name, never the value. */
export function llmKey(keyVar: string, env: Record<string, string | undefined> = loadEnv()): string {
  const key = env[keyVar]?.trim();
  if (!key) throw new ConfigError(`${keyVar} is missing: add it to .env`);
  return key;
}

/**
 * What `npm run live` needs (PRD P3–P6): the keys its callers send, its database (a postgres:// URL, or a folder in the
 * repo), its mode, Meko if it's on, who may sign in, and the address it listens on: this computer's own, unless it's told otherwise.
 */
export const liveConfig = (env: Record<string, string | undefined> = loadEnv()) => ({
  keys: apiKeys(env.TRIPWIRE_API_KEYS),
  database: databaseAt(env.DATABASE_URL),
  mode: modeNamed(env.TRIPWIRE_MODE),
  meko: sharingWith(env),
  analysts: analystsIn(env.TRIPWIRE_ANALYSTS),
  host: env.TRIPWIRE_HOST?.trim() || "127.0.0.1",
});

const MAKE_KEY = `node -p "require('crypto').randomBytes(32).toString('hex')"`;
const isLongEnough = (key: string) => /^\S{32,}$/.test(key);

/** Off unless it's turned on: it sends data out, and spends the account's quota. */
function sharingWith(env: Record<string, string | undefined>): (MekoConfig & { idKey: string }) | undefined {
  const setting = env.TRIPWIRE_MEKO?.trim() || "off";
  if (setting === "off") return undefined;
  if (setting !== "on") throw new ConfigError("TRIPWIRE_MEKO must be on or off");
  const idKey = env.TRIPWIRE_ID_KEY?.trim() ?? "";
  if (!isLongEnough(idKey)) throw new ConfigError(`TRIPWIRE_ID_KEY needs at least 32 characters, and no spaces: make one with ${MAKE_KEY}`);
  return { ...mekoConfig(env), idKey };
}

/** Shadow unless it's told otherwise, so nobody's customers are stopped by a setting that was forgotten. */
function modeNamed(name = ""): Mode {
  const mode = name.trim() || "shadow";
  const known = MODES.find((m) => m === mode);
  if (!known) throw new ConfigError(`TRIPWIRE_MODE must be one of ${MODES.join(", ")}`);
  return known;
}

const listed = (list: string) => list.split(",").map((entry) => entry.trim()).filter(Boolean);

/** Without any, there's no desk. */
function analystsIn(list = ""): Analyst[] {
  const analysts = listed(list).map((entry) => {
    const analyst = analystIn(entry);
    if (!analyst) throw new ConfigError("every entry in TRIPWIRE_ANALYSTS must be as npm run analyst -- <name> <viewer|reviewer> prints it");
    return analyst;
  });
  if (new Set(analysts.map((a) => a.name)).size < analysts.length) throw new ConfigError("TRIPWIRE_ANALYSTS has two entries for the same name");
  return analysts;
}

function apiKeys(list = ""): string[] {
  const keys = listed(list);
  if (keys.length === 0) throw new ConfigError(`TRIPWIRE_API_KEYS is missing: add one to .env, made with ${MAKE_KEY}`);
  if (!keys.every(isLongEnough)) throw new ConfigError("every key in TRIPWIRE_API_KEYS needs at least 32 characters, and no spaces");
  return keys;
}

const isPostgres = (address: string) => /^postgres(ql)?:\/\//.test(address) && URL.canParse(address);

function databaseAt(where = ""): string {
  const database = where.trim() || "live-db";
  if (isPostgres(database)) return database;
  if (database.includes("://")) throw new ConfigError("DATABASE_URL must be a postgres:// URL, or a folder");
  return resolve(dirname(ENV_FILE), database);
}

function loadEnv(): Record<string, string | undefined> {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  return process.env;
}

function httpsUrl(env: Record<string, string | undefined>, name: string, fallback: string): URL {
  let url: URL;
  try {
    url = new URL(env[name] ?? fallback);
  } catch {
    throw new ConfigError(`${name} isn't a valid URL`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`${name} must use https`);
  return url;
}
