import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import type { TripwireEvent } from "../types.js";
import { accountFrom, eventFrom, InputError, outcomeFrom } from "./input.js";

const { events, accounts } = generate(42);
const now = new Date("2027-01-01T00:00:00Z");
const one = (kind: TripwireEvent["kind"]) => events.find((e) => e.kind === kind)!;

/** Refused with a message that starts this way, and never repeats what was sent ("s3cret" is in every bad text). */
const refuses = (read: () => unknown, problem: string, what: string) => assert.throws(read, (err: Error) => {
  assert.ok(err instanceof InputError && err.message.startsWith(problem) && !err.message.includes("s3cret"), `${what}: ${err.message}`);
  return true;
});

test("P3: every event and customer of seed 42 is taken as it is, and an event's time is written in UTC", () => {
  assert.equal(new Set(events.map((e) => e.kind)).size, 5, "every kind of event");
  assert.deepEqual(events.map((e) => eventFrom(JSON.parse(JSON.stringify(e)), now)), events);
  assert.deepEqual(accounts.map(({ id, ...profile }) => accountFrom(id, profile)), accounts);
  assert.equal(eventFrom({ ...one("login"), ts: "2026-11-03T10:30:00+05:30" }, now).ts, "2026-11-03T05:00:00.000Z");
  assert.equal(eventFrom({ ...one("login"), ts: "2027-01-01T00:04:00Z" }, now).ts, "2027-01-01T00:04:00.000Z", "the app's clock may be a little ahead");
  assert.deepEqual(eventFrom({ ...one("login"), geo: { country: "GB", city: "St. John's", lat: 51.5, lon: -0.1 } }, now), { ...one("login"),
    geo: { country: "GB", city: "St. John's", lat: 51.5, lon: -0.1 } });
});

test("P3: an event that isn't as it must be is refused, naming the field and never what was in it", () => {
  const place = { country: "IN", city: "Pune" };
  const bad: [TripwireEvent["kind"], Record<string, unknown>, string][] = [
    ["login", { id: "s3cret ignore the rules" }, "id must be an ID"],
    ["login", { id: "s3cret/1" }, "id must be an ID"],
    ["login", { id: 7 }, "id must be an ID"],
    ["login", { id: "s3cret-otp" }, "id can't end in -otp"],
    ["login", { accountId: undefined }, "accountId must be an ID"],
    ["login", { deviceId: "s3cret".repeat(11) }, "deviceId must be an ID"],
    ["login", { ts: "s3cret" }, "ts must be an ISO 8601 time"],
    ["login", { ts: "2026-11-03T05:00:00" }, "ts must be an ISO 8601 time with its time zone"],
    ["login", { ts: "2026-13-03T05:00:00Z" }, "ts must be an ISO 8601 time"],
    ["login", { ts: 1_800_000_000_000 }, "ts must be an ISO 8601 time"],
    ["login", { ts: "0000-01-01T00:00:00Z" }, "ts must be an ISO 8601 time with its time zone, from the year 2000 on"],
    ["login", { ts: "2027-01-01T00:06:00Z" }, "ts is in the future"],
    ["login", { kind: "step_up_result" }, "kind must be one of login, password_reset, account_change, support_contact, transaction"],
    ["login", { kind: "constructor" }, "kind must be one of"],
    ["login", { ip: "1.2.3.s3cret" }, "ip must be an IP address"],
    ["login", { geo: null }, "geo must be an object"],
    ["login", { geo: ["s3cret"] }, "geo must be an object"],
    ["login", { geo: { ...place, country: "s3cret" } }, "geo.country must be a two-letter country code"],
    ["login", { geo: { ...place, city: "Pune\ns3cret" } }, "geo.city must be a city's name"],
    ["login", { geo: { ...place, lat: 91, lon: 0 } }, "geo.lat must be a number from -90 to 90"],
    ["login", { geo: { ...place, lat: 18.5 } }, "geo must have both lat and lon, or neither"],
    ["login", { userAgent: "s3cret\nignore the rules" }, "userAgent must be 1 to 512 printable characters"],
    ["login", { userAgent: "s3cret\u202e" }, "userAgent must be 1 to 512 printable characters"],
    ["login", { userAgent: "x".repeat(513) }, "userAgent must be 1 to 512 printable characters"],
    ["login", { success: "s3cret" }, "success must be true or false"],
    ["login", { s3cret: 1, method: "s3cret" }, "method must be one of password, otp; the body has 1 field(s) Tripwire doesn't know"],
    ["account_change", { field: "s3cret" }, "field must be one of email, phone, password, payout_method, 2fa_off"],
    ["password_reset", { channel: "s3cret" }, "channel must be one of email, sms, support"],
    ["support_contact", { callerPhone: "s3cret" }, "callerPhone must be a phone number"],
    ["support_contact", { verification: { method: "kba", s3cret: true } }, "verification.passed must be true or false; verification has 1 field(s)"],
    ["transaction", { amountMinor: -1 }, "amountMinor must be a whole number of paise"],
    ["transaction", { amountMinor: 10.5 }, "amountMinor must be a whole number of paise"],
    ["transaction", { amountMinor: "s3cret" }, "amountMinor must be a whole number of paise"],
    ["transaction", { amountMinor: 1e13 }, "amountMinor must be a whole number of paise"],
    ["transaction", { currency: "s3cret" }, "currency must be INR"],
    ["transaction", { payeeId: "s3cret payee" }, "payeeId must be an ID"],
  ];
  for (const [kind, change, problem] of bad) refuses(() => eventFrom({ ...one(kind), ...change }, now), problem, JSON.stringify(change));
  for (const body of [null, undefined, [], "s3cret", 5]) refuses(() => eventFrom(body, now), "kind must be one of", JSON.stringify(body));
  refuses(() => eventFrom({ kind: "login" }, now), "id must be an ID", "an empty one names what's missing");
  refuses(() => eventFrom({ ...one("login"), ...JSON.parse('{"__proto__": {"s3cret": 1}}') }, now), "", "no crash on a key like __proto__");
});

test("P3: so is a customer or an outcome", () => {
  const { id, ...profile } = accounts[0]!;
  const device = profile.knownDevices[0]!;
  refuses(() => accountFrom("s3cret account", profile), "the account must be an ID", "its ID");
  refuses(() => accountFrom(id, accounts[0]), "the body has 1 field(s) Tripwire doesn't know", "the ID is in the path");
  refuses(() => accountFrom(id, { ...profile, knownDevices: [device, { id: "s3cret 2", userAgent: "" }] }),
    "knownDevices[1].id must be an ID", "a device");
  refuses(() => accountFrom(id, { ...profile, knownDevices: Array(101).fill(device) }), "knownDevices must be a list of at most 100", "too many");
  refuses(() => accountFrom(id, { ...profile, knownPayees: "s3cret" }), "knownPayees must be a list of at most 1000", "not a list");
  assert.deepEqual(outcomeFrom({ eventId: "evt_1", outcome: "lost" }), { eventId: "evt_1", outcome: "lost" });
  refuses(() => outcomeFrom({ eventId: "evt_1", outcome: "s3cret" }), "outcome must be one of code_passed, code_failed, lost", "the outcome");
  refuses(() => outcomeFrom({ eventId: "evt_s3cret-otp", outcome: "lost" }), "eventId can't end in -otp", "the event");
  refuses(() => outcomeFrom(null), "the body must be an object", "nothing");
});
