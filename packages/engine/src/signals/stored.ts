import { entitiesOf } from "../agents/index.js";
import type { Db } from "../store/db.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import type { SignalStore } from "./local.js";

/** On one thing an event shares with earlier ones, the newest 100 signals of each rule and score. It finds them step by step in one index, however many others there are. */
const newest = (column: string, param: string) => `(with recursive kinds as (
    (select rule_id, score from signals where ${column} = ${param} order by rule_id, score limit 1) union all
    select next.* from kinds k, lateral (select rule_id, score from signals
      where ${column} = ${param} and (rule_id, score) > (k.rule_id, k.score) order by rule_id, score limit 1) next)
  select recent.* from kinds k, lateral (select n, body from signals where ${column} = ${param} and rule_id = k.rule_id and score = k.score
    and ts <= $1 and ts >= $1::timestamptz - interval '72 hours' order by ts desc limit 100) recent)`;

/** The signals `isRelevant` would keep. A flood pushes out only those like its own, so nobody can bury a strong signal, or slow down every event after it. */
const RELEVANT = `select distinct on (n) body from (
  ${newest("account_id", "$2")} union all ${newest("device_id", "$3")} union all ${newest("ip", "$4")} union all ${newest("payee_id", "$5")}
) linked order by n`;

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
