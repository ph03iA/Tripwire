/**
 * `npm run analyst -- <name> <viewer|reviewer>`: a new password for an analyst (PRD P5), shown once, and their entry for
 * TRIPWIRE_ANALYSTS. It writes nothing, so whoever runs the service decides who gets in.
 */
import { analystIn, hashOf, makePassword } from "./analysts.js";

const [name = "", role = ""] = process.argv.slice(2);
const password = makePassword();
const entry = `${name.toLowerCase()}:${role}:${hashOf(password)}`;
if (analystIn(entry)) {
  console.log(`${name.toLowerCase()}'s password, shown only this once:\n\n  ${password}\n`);
  console.log(`Add this to TRIPWIRE_ANALYSTS in .env, with a comma between entries, and restart npm run live:\n\n  ${entry}`);
} else {
  console.error("Usage: npm run analyst -- <name> <viewer|reviewer>\nA name is up to 64 letters, digits, . _ @ or -, and not tripwire.");
  process.exitCode = 1;
}
