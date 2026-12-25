import type { Contracts } from "nanocode-ts";

/**
 * PostgreSQL as Nanocode's store. The SDK keeps the session logs in tables of
 * its own. An `entity` names a harness that shares the database with others.
 */
export function postgresStorage(sql: Contracts.SqlHost, entity = "") {
  // Every session shares one compiled module, which on Bun can compute another GateLog key.
  if (process.versions.bun) throw new Error("PostgreSQL session storage requires Node.js");
  if (entity && !/^[0-9a-f]{64}$/.test(entity)) throw new Error("Invalid entity hash");
  const prefix = entity ? entity + ":" : "";
  const host: Contracts.SqlHost = { ...sql, dialect: "postgres" };
  return { sql: host, prefix, harness: () => claimHarness(host, prefix) };
}

// A harness owns its metadata and all session logs together. Lock the owner
// row through commit so a takeover cannot race an old checkpoint or deletion.
async function claimHarness(sql: Contracts.SqlHost, prefix: string): Promise<Contracts.SqlHost> {
  const owner = crypto.randomUUID();
  await sql.transaction(
    "store",
    "claim",
    [
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_owners (entity TEXT PRIMARY KEY, owner TEXT NOT NULL)",
      ],
      ["CREATE TABLE IF NOT EXISTS alchemy_nanocode (key TEXT PRIMARY KEY, value TEXT NOT NULL)"],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_history (session TEXT NOT NULL, seq BIGINT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(session,seq))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_turns (session TEXT NOT NULL, id TEXT NOT NULL, outcome TEXT NOT NULL, start BIGINT NOT NULL, size BIGINT NOT NULL, PRIMARY KEY(session,id))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_calls (session TEXT NOT NULL, id TEXT NOT NULL, turn TEXT, name TEXT, context TEXT, receipt TEXT, PRIMARY KEY(session,id))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_inbox (session TEXT NOT NULL, rowid BIGSERIAL, id TEXT NOT NULL, prompt TEXT, model TEXT, steer TEXT, PRIMARY KEY(session,id))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_media (session TEXT NOT NULL, id TEXT NOT NULL, part BIGINT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(session,id,part))",
      ],
      [
        "INSERT INTO alchemy_nc_owners VALUES ($1,$2) ON CONFLICT(entity) DO UPDATE SET owner=excluded.owner",
        prefix,
        owner,
      ],
    ],
    "schema",
  );
  const check: Contracts.Statement = [
    `DO $$ BEGIN
    PERFORM 1 FROM alchemy_nc_owners WHERE entity='${prefix}' AND owner='${owner}' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale Nanocode harness writer'; END IF;
  END $$`,
  ];
  return {
    ...sql,
    async transaction(kind, operation, statements, access, reach) {
      if (access === "read") return sql.transaction(kind, operation, statements, access, reach);
      const results = await sql.transaction(kind, operation, [check, ...statements], access, reach);
      return results.slice(1);
    },
  };
}

/**
 * Delete a session's log, once the SDK made its tables. Nanocode has no
 * operation that does: these are the rows its GateLog keeps under the id,
 * which is a UUID.
 */
export const forgetLog = (id: string): Contracts.Statement => [
  `DO $$ BEGIN
    IF to_regclass('mws_log_owner') IS NULL THEN RETURN; END IF;
    DELETE FROM mws_log x USING mws_log_owner o WHERE x.session=o.session AND starts_with(o.id,'${id}');
    DELETE FROM mws_log_chunk x USING mws_log_owner o WHERE x.session=o.session AND starts_with(o.id,'${id}');
    DELETE FROM mws_log_base x USING mws_log_owner o WHERE x.session=o.session AND starts_with(o.id,'${id}');
    DELETE FROM mws_log_owner WHERE starts_with(id,'${id}');
    DELETE FROM mws_log_template WHERE digest >= '\\x006e616e6f636f64652d'::bytea
      AND digest < '\\x006e616e6f636f64652e'::bytea AND position(convert_to('${id}','UTF8') IN digest) > 0;
  END $$`,
];
