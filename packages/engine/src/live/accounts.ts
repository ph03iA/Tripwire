import type { AgentContext } from "../agents/types.js";
import { type Db, SavedMap } from "../store/db.js";
import type { AccountProfile } from "../types.js";

/** The customers a live service knows (PRD P3), as their app last described them. */
export type Accounts = Pick<AgentContext, "profile" | "uaShare"> & {
  /** Adds a customer, or replaces what was known about one. */
  put(profile: AccountProfile): Promise<void>;
};

/** shortcut: every profile is held in memory; past about 200,000 customers, look them up in the database instead. */
export async function openAccounts(db: Db): Promise<Accounts> {
  const profiles = await SavedMap.load<AccountProfile>(db, "accounts");
  const browsers = new Map<string, number>(); // how many known devices use each browser string
  let devices = 0;
  const count = (p: AccountProfile | undefined, by: 1 | -1) => {
    for (const { userAgent } of p?.knownDevices ?? []) {
      browsers.set(userAgent, (browsers.get(userAgent) ?? 0) + by);
      devices += by;
    }
  };
  for (const p of profiles.values()) count(p, 1);
  return {
    profile: (id) => profiles.get(id),
    uaShare: (userAgent) => (devices ? (browsers.get(userAgent) ?? 0) / devices : 1), // with nobody to compare with, nothing is rare
    async put(p) {
      count(profiles.get(p.id), -1);
      count(p, 1);
      profiles.set(p.id, p);
      await profiles.save(db);
    },
  };
}
