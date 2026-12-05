import { createHash } from "node:crypto";
import { basename } from "node:path";
import { knowledgeFiles, playbookFiles, POLICY_FILE } from "../knowledge/upload.js";
import type { Mcp } from "./mcp.js";
import { MekoError } from "./retry.js";

type Memory = { id: string; data: string; agent_id: string; conversation_id: string; run_id?: string; metadata?: unknown };
type Message = { id: string; seed?: string; input: string; output: string };
type Conversation = { id: string; agent_id: string; title: string; messages: Message[] };
type Artifact = { text: string; answer: { artifact_id: string; content_hash: string; filename: string; content_type: string; size_bytes: number; stored_in: "db" } };
type Args = Record<string, unknown>;

/** The words a memory search matches on: IDs like acc_0042 or dev_9f3a, and IP addresses. */
const ID_WORD = /\b(?:[a-z]{3}_[0-9a-z]+|\d{1,3}(?:\.\d{1,3}){3})\b/g;

export type DryMeko = Mcp & { memories: Map<string, Memory>; promoted: Map<string, Memory>; conversations: Map<string, Conversation>; artifacts: Map<string, Artifact> };

/** Meko lists conversation IDs with dashes (K4). */
const dashed = (id: string) => (/^[0-9a-f]{32}$/.test(id) ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}` : id);
const pageOf = <T>(all: T[], a: Args) => {
  const size = Number(a.page_size ?? 100);
  const page = Number(a.page ?? 1);
  return { rows: all.slice((page - 1) * size, page * size), page, total_pages: Math.max(1, Math.ceil(all.length / size)) };
};

/** The stand-in's knowledge base holds every knowledge doc, under these IDs. */
const dryId = (file: string) => `dry:${basename(file)}`;
export const dryDocuments = () => ({ policy: dryId(POLICY_FILE), playbooks: playbookFiles().map(dryId) });

/**
 * An in-process stand-in for Meko's MCP tools, with the answer shapes the live API gave in the week-1 checks.
 * `--meko dry` runs the whole ON pipeline against it to count the calls a run needs before spending quota
 * (spec §6), and the tests use it as their Meko. Its search is ideal keyword matching, so a live run can only
 * retrieve less. Like Meko (K6), it saves a memory from each turn's user input, so the R8 audit has work to do.
 */
export function dryMeko(): DryMeko {
  const memories = new Map<string, Memory>();
  const promoted = new Map<string, Memory>(); // approved patterns (L4)
  const conversations = new Map<string, Conversation>();
  const artifacts = new Map<string, Artifact>(); // by content hash
  const calls = new Map<string, number>();
  let n = 0;
  const next = (prefix: string) => `${prefix}-${String(++n).padStart(6, "0")}`;
  const conversation = (a: Args) => {
    const c = conversations.get(String(a.conversation_id));
    if (!c) throw new MekoError("not_found");
    return c;
  };

  const tools: Record<string, (a: Args) => unknown> = {
    conversation_create(a) {
      const id = typeof a.session_id === "string" ? a.session_id : next("conv");
      if (!conversations.has(id)) conversations.set(id, { id, agent_id: String(a.agent_id), title: String(a.title), messages: [] });
      return { id, agent_id: a.agent_id, title: a.title };
    },
    conversation_get: (a) => conversation(a),
    conversation_add_message(a) {
      const c = conversation(a);
      const repeat = c.messages.find((m) => a.seed !== undefined && m.seed === a.seed);
      if (repeat) return { status: "accepted", message_id: repeat.id, conversation_id: c.id };
      const message = { id: next("msg"), seed: a.seed as string | undefined, input: String(a.input), output: String(a.output) };
      c.messages.push(message);
      const id = next("mem");
      memories.set(id, { id, data: `User asked: ${message.input}`, agent_id: c.agent_id, conversation_id: c.id }); // K6
      return { status: "accepted", message_id: message.id, conversation_id: c.id }; // Meko's receipt (K10)
    },
    memory_add(a) {
      const id = next("mem");
      const conversationId = String(a.conversation_id);
      memories.set(id, { id, data: String(a.text), agent_id: String(a.agent_id), conversation_id: conversationId, run_id: conversationId,
        metadata: typeof a.metadata === "string" ? JSON.parse(a.metadata) : a.metadata });
      return { results: [{ id, memory: a.text, event: "ADD" }] };
    },
    memory_search(a) {
      const words = new Set(String(a.query).match(ID_WORD) ?? []);
      const hits = [...memories.values()].filter((m) => a.run_id === undefined || m.run_id === a.run_id)
        .map((m) => ({ m, score: [...words].filter((w) => m.data.includes(w)).length }))
        .filter((h) => h.score > 0)
        .sort((x, y) => y.score - x.score);
      return { results: hits.slice(0, Number(a.limit ?? 10)).map(({ m, score }) => ({ id: m.id, memory: m.data, metadata: m.metadata, score })) };
    },
    knowledgebase_search(a) {
      // First every approved pattern holding a phrase the query quotes, such as a browser string (A6), as Meko returns them (K3).
      const quoted = String(a.query).match(/"[^"]+"/g) ?? [];
      const learned = [...promoted.values()].filter((m) => quoted.some((q) => m.data.includes(q))).map((m) => ({ id: next("chunk"),
        document_id: dashed(m.conversation_id), chunk_text: m.data, metadata_filters: { source: "memory", agent_id: m.agent_id, memory_id: m.id } }));
      // Then one passage from every knowledge doc, in file order: the trace has to pick the right document itself.
      const docs = knowledgeFiles().slice(0, Math.max(0, Number(a.limit ?? 10) - learned.length)).map((f) => ({ id: next("chunk"), document_id: dryId(f),
        chunk_text: `(dry run) a passage of ${basename(f)} for "${String(a.query)}"`, metadata_filters: { source: "upload" } }));
      const results = [...learned, ...docs].slice(0, Number(a.limit ?? 10));
      return { results, count: results.length };
    },
    memory_delete_all(a) {
      const doomed = [...memories.values()].filter((m) => m.agent_id === a.agent_id && (a.run_id === undefined || m.run_id === a.run_id));
      for (const m of doomed) memories.delete(m.id);
      return { deleted_count: doomed.length, complete: true };
    },
    memory_get_all(a) {
      // Like Meko, it lists the whole datapack whatever conversation it's given.
      if (!a.promoted) {
        const { rows, ...page } = pageOf([...memories.values()], a);
        return { memories: rows, ...page };
      }
      const { rows, ...page } = pageOf([...promoted.values()], a);
      return { promoted_memories: rows.map((m) => ({ id: m.id, conversation_id: dashed(m.conversation_id), agent_id: m.agent_id, data: m.data })),
        total: promoted.size, ...page };
    },
    memory_promote(a) {
      // A promoted memory leaves the private store (K4), and a repeat comes back in not_found_ids.
      const ids = (a.memory_ids as string[] | undefined) ?? [];
      const inserted = ids.filter((id) => memories.has(id));
      for (const id of inserted) {
        promoted.set(id, memories.get(id)!);
        memories.delete(id);
      }
      return { inserted_ids: inserted, updated_ids: [], not_found_ids: ids.filter((id) => !inserted.includes(id)) };
    },
    memory_delete_by_id: (a) => ({ deleted: memories.delete(String(a.memory_id)) }),
    artifact_put(a) {
      // The same bytes return the same artifact (the M3 artifacts check), so its answer echoes the first upload.
      const bytes = Buffer.from(String(a.content_base64), "base64");
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (!artifacts.has(hash)) artifacts.set(hash, { text: bytes.toString(), answer: { artifact_id: next("art"), content_hash: hash, filename: String(a.filename),
        content_type: String(a.content_type), size_bytes: bytes.length, stored_in: "db" } });
      return artifacts.get(hash)!.answer;
    },
  };

  return {
    calls,
    memories,
    promoted,
    conversations,
    artifacts,
    async call(tool, args) {
      calls.set(tool, (calls.get(tool) ?? 0) + 1);
      const run = tools[tool];
      if (!run) throw new MekoError(`${tool}: not in the dry-run stand-in`);
      try {
        return structuredClone(run(args));
      } catch (err) {
        throw err instanceof MekoError ? new MekoError(`${tool}: ${err.message}`) : err;
      }
    },
    tools: async () => [],
    close: async () => {},
  };
}
