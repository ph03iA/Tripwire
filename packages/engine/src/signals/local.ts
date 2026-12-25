import { isCloselyLinked, type Recall, sharesIp } from "../agents/index.js";
import { namesEntity } from "../agents/judgment.js";
import type { AgentName, RiskSignal, TripwireEvent } from "../types.js";

export const RECALL_WINDOW_MS = 72 * 3_600_000; // PRD C2: signals older than 72 h don't count

export type SignalStore = {
  write(s: RiskSignal): Promise<void>;
  recall: Recall;
  /** Earlier signals the decision on an event this agent owns may use: in OFF mode, only the owner's own (PRD R4). */
  forDecision(owner: AgentName, e: TripwireEvent): Promise<RiskSignal[]>;
  /** Whether that decision may use a signal on the event itself. */
  sees(owner: AgentName, s: RiskSignal): boolean;
  /** need_more (M2.5): earlier signals naming the entity the decision agent asked about ("device:dev_1"); in OFF mode only the owner's. */
  lookup(owner: AgentName, e: TripwireEvent, entity: string): Promise<RiskSignal[]>;
};

/** Written before the event and inside the recall window. */
export function inWindow(s: RiskSignal, e: TripwireEvent): boolean {
  const age = Date.parse(e.ts) - Date.parse(s.ts);
  return age >= 0 && age <= RECALL_WINDOW_MS;
}

/** Same account, or a shared device, IP or payee, inside the recall window. ON mode (M2) applies the same test to Meko results. */
export const isRelevant = (s: RiskSignal, e: TripwireEvent): boolean => inWindow(s, e) && (isCloselyLinked(s, e) || sharesIp(s, e));

/** OFF mode (PRD R4): each agent keeps its own signals in process and recalls only those. */
export function localSignals(): SignalStore {
  const byAgent = new Map<AgentName, RiskSignal[]>();
  const recall: Recall = async (agent, e) => (byAgent.get(agent) ?? []).filter((s) => isRelevant(s, e));
  return {
    async write(s) {
      const own = byAgent.get(s.agent) ?? [];
      own.push(s);
      byAgent.set(s.agent, own);
    },
    recall,
    forDecision: async (owner, e) => (await recall(owner, e)).filter((s) => s.eventId !== e.id),
    sees: (owner, s) => s.agent === owner,
    lookup: async (owner, e, entity) => {
      const names = namesEntity(entity);
      return names ? (byAgent.get(owner) ?? []).filter((s) => names(s) && inWindow(s, e)) : [];
    },
  };
}
