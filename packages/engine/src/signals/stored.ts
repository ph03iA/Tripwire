import { entitiesOf } from "../agents/index.js";
import type { Db } from "../store/db.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import type { SignalStore } from "./local.js";

/** The newest 1,000 on one thing an event shares: whoever floods an account, a device or an address can't slow down every event after it. */
const newest = (column: string, param: string) =>
  `(select n from signals where ${column} = ${param} and ts <= $1 and ts >= $1::timestamptz - interval '72 hours' order by ts desc limit 1000)`;

/**
 * Of the signals `isRelevant` would keep, each rule's strongest 100 on the account and 100 elsewhere. Counting by rule
 * keeps an attacker from burying a strong signal under weak ones.
 */
const RELEVANT = `select body from (
  select n, body, row_number() over (partition by rule_id, account_id = $2 order by score desc, ts desc, event_id) as place from signals
  where n in (${newest("account_id", "$2")} union ${newest("device_id", "$3")} union ${newest("ip", "$4")} union ${newest("payee_id", "$5")})
) relevant where place <= 100 order by n`;

/** A lasting service's signals (PRD P2): every agent's, as in ON mode, read from the database its journal writes them to. */
export function storedSignals(db: Db): SignalStore {
  const recall = async (e: TripwireEvent) => {
    const { deviceId = null, ip = null, payeeId = null } = entitiesOf(e);
    return (await db.query<{ body: RiskSignal }>(RELEVANT, [e.ts, e.accountId, deviceId, ip, payeeId])).map((r) => r.body);
  };
  return {
    write: async () => {},
    recall: (_agent, e) => recall(e),
    forDecision: async (_owner, e) => (await recall(e)).filter((s) => s.eventId !== e.id),
    sees: () => true,
    lookup: async () => [], // only a model asks for more, and a lasting service runs on the rules alone
  };
}
