import { DatabaseSync } from "node:sqlite";
/**
 * Runs `deleting` over `Pi.SqliteFileStorage` on Node.js and prints what it left,
 * as JSON. The test runner is Bun, where the file is opened with
 * `bun:sqlite`; this is the same case where it is opened with `node:sqlite`:
 * `node PiSqliteFile.ts <path to the file>`.
 */
import * as Pi from "@alchemy.run/pi";
import * as Effect from "effect/Effect";
import { deleting } from "./PiNotes.ts";

const path = process.argv[2]!;

/** Every row of every table in the file, read on a connection of its own. */
const read = Effect.sync(() => {
  const database = new DatabaseSync(path, { readOnly: true });
  const tables = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;
  const rows = tables.map(({ name }) => [name, database.prepare(`SELECT * FROM "${name}"`).all()]);
  database.close();
  return JSON.stringify(rows);
});

const report = await Effect.runPromise(deleting(Pi.SqliteFileStorage(path), read));
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exit(0);
