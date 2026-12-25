/**
 * What a running service says (PRD P6): one JSON line each on stdout, for whatever collects them. Never a customer's ID,
 * nor anything a caller sent: that's in the database, and analysts see it at the desk.
 */
export type Log = Record<"info" | "error", (msg: string) => void>;

const line = (level: keyof Log, write: (line: string) => void) => (msg: string) => write(JSON.stringify({ at: new Date().toISOString(), level, msg }));
export const jsonLog = (write: (line: string) => void = console.log): Log => ({ info: line("info", write), error: line("error", write) });
