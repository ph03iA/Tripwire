import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Someone who may sign in to the desk (PRD P5). Both roles see everything, and only a reviewer can change anything. */
export type Analyst = { name: string; role: "viewer" | "reviewer"; passwordHash: string };

/** No secret goes into a hash that could be guessed: API keys are long, and passwords are made below. */
export const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
/** Compared in constant time, so how long a wrong one takes gives nothing away. */
export const fits = (secret: string, hash: string) => timingSafeEqual(Buffer.from(hashOf(secret), "hex"), Buffer.from(hash, "hex"));

/** shortcut: 160 random bits can't be guessed, so a plain hash is enough, and tries aren't limited; once people pick their own passwords, use scrypt, limit them, and put CodeQL's rule back (security.yml). */
export const makePassword = () => randomBytes(20).toString("base64url");

const ENTRY = /^((?!tripwire:)[a-z0-9][a-z0-9._@-]{0,63}):(viewer|reviewer):([0-9a-f]{64})$/;
/** An analyst as TRIPWIRE_ANALYSTS lists them, name:role:hash. Not one called tripwire: the log uses that name for what Tripwire does itself. */
export function analystIn(entry: string): Analyst | undefined {
  const [, name, role, passwordHash] = ENTRY.exec(entry) ?? [];
  return name ? { name, role: role as Analyst["role"], passwordHash: passwordHash! } : undefined;
}

const SHIFT_MS = 12 * 3_600_000;
const NOBODY = hashOf(makePassword());

/** Who is signed in, kept in memory only: a restart signs everyone out, whoever was taken off the list included. */
export function openSessions(analysts: Analyst[], now: () => number) {
  const open = new Map<string, { analyst: Analyst; until: number }>();
  return {
    /** The new session's ID, or nothing when the name and the password don't belong together. */
    signIn(name: string, password: string): { id: string; analyst: Analyst } | undefined {
      const analyst = analysts.find((a) => a.name === name);
      if (!fits(password, analyst?.passwordHash ?? NOBODY) || !analyst) return undefined;
      for (const [id, { until }] of open) if (until <= now()) open.delete(id);
      const id = randomBytes(32).toString("base64url");
      open.set(id, { analyst, until: now() + SHIFT_MS });
      return { id, analyst };
    },
    analyst(id = ""): Analyst | undefined {
      const session = open.get(id);
      return session && session.until > now() ? session.analyst : undefined;
    },
    signOut: (id = "") => void open.delete(id),
  };
}
