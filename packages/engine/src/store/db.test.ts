import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openDb, SavedMap, transaction } from "./db.js";

/** Where a test keeps a database: a folder that isn't there yet, and is gone when the test is. */
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return join(dir, "nested", "db");
}

test("a transaction is all or nothing, and what's in a folder is there when it's opened again", async (t) => {
  const where = folder(t);
  const db = await openDb(where);
  const lost = (id: string) => db.query("insert into losses (id, body) values ($1, '1')", [id]);
  await transaction(db, () => lost("kept"));
  await assert.rejects(transaction(db, async () => {
    await lost("undone");
    await lost("kept"); // already there
  }), /duplicate key/);
  await transaction(db, () => lost("next"));
  await db.close();

  const again = await openDb(where);
  assert.deepEqual(await again.query("select id from losses order by n"), [{ id: "kept" }, { id: "next" }]);
  await again.close();
});

test("one Tripwire at a time uses a folder, and one that a newer Tripwire has changed is refused", async (t) => {
  const where = folder(t);
  const db = await openDb(where);
  await assert.rejects(openDb(where), /another Tripwire \(pid \d+, since .*\) is using the database in/);
  await db.query("insert into migrations (id) values (999)");
  await db.close();
  await assert.rejects(openDb(where), /the database is at version 999, and this Tripwire only knows \d+: run the newer one/);
  assert.ok(!existsSync(`${where}.lock`), "refused, it lets go of the folder");
});

test("a saved map comes back with its entries in the order they were first set, and only once they're saved", async () => {
  const db = await openDb();
  const map = await SavedMap.load<object>(db, "cases");
  for (const id of ["b", "a", "c", "d"]) map.set(id, { id });
  map.set("b", { id: "b", changed: true });
  map.delete("c");
  assert.deepEqual([...(await SavedMap.load(db, "cases"))], [], "not saved yet");
  await map.save(db);
  map.delete("d");
  map.set("e", { z: 1, a: 2 });
  await map.save(db);
  const loaded = await SavedMap.load<object>(db, "cases");
  assert.equal(JSON.stringify([...loaded]), JSON.stringify([["b", { id: "b", changed: true }], ["a", { id: "a" }], ["e", { z: 1, a: 2 }]]), "each value as it was written");
  await db.close();
});
