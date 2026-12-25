import { openService } from "./service.js";

/** The service as a process of its own, for a test to kill (service.test.ts): its database, and one call per message. */
const service = await openService({ database: process.argv[2]!, mode: "enforce" });
process.on("message", async ({ call, args }: { call: "handle"; args: Parameters<typeof service.handle> }) => {
  process.send!({ answer: await service[call](...args) });
});
process.send!("ready");
