import { generate } from "../generator/generate.js";
import { browserShares } from "../runner/replay.js";
import { openService } from "./service.js";

/** The service as a process of its own, for a test to kill (service.test.ts): a seed's accounts, a database, and one call per message. */
const [seed, database] = process.argv.slice(2);
const { accounts } = generate(Number(seed));
const service = await openService({ database: database!, profile: (id) => accounts.find((a) => a.id === id), uaShare: browserShares(accounts) });
process.on("message", async ({ call, args }: { call: "handle"; args: Parameters<typeof service.handle> }) => {
  process.send!({ answer: await service[call](...args) });
});
process.send!("ready");
