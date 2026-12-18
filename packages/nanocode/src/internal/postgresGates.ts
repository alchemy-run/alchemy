import type { Contracts } from "nanocode-ts";
import { StorageError } from "../Errors.ts";

function binary(value: Contracts.SqlValue | undefined) {
  if (!(value instanceof ArrayBuffer)) throw new Error("Missing Nanocode gate data");
  return new Uint8Array(value);
}

function head(row: Contracts.SqlValue[]): Contracts.GateHead {
  const [epoch, last, root] = row.slice(0, 3).map(Number);
  if (![epoch, last, root].every(Number.isSafeInteger))
    throw new Error("Invalid Nanocode gate head");
  return { epoch: epoch!, last: last!, root: root! };
}

// In a4c8bfd each chunk stores a 32-byte digest, unsigned LEB128 length and payload.
function unpack(data: Uint8Array) {
  const parts: { hash: Uint8Array; body: Uint8Array }[] = [];
  let pos = 0;
  while (pos < data.length) {
    const hash = data.subarray(pos, pos + 32);
    pos += 32;
    let length = 0;
    for (let shift = 0; ; shift += 7) {
      if (pos >= data.length || shift > 28) throw new Error("Invalid Nanocode chunk length");
      const byte = data[pos++]!;
      length += (byte & 127) * 2 ** shift;
      if (byte < 128) break;
    }
    if (pos + length > data.length) throw new Error("Truncated Nanocode chunk");
    parts.push({ hash, body: data.subarray(pos, pos + length) });
    pos += length;
  }
  return parts;
}

export async function postgresStorage(sql: Contracts.SqlHost, entity = "") {
  if (entity && !/^[0-9a-f]{64}$/.test(entity)) throw new Error("Invalid entity hash");
  const prefix = entity ? entity + ":" : "";
  await sql.transaction(
    "log",
    "initialize",
    [
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_head (id TEXT PRIMARY KEY,epoch BIGINT NOT NULL,tail BIGINT NOT NULL,root BIGINT NOT NULL)",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_gate (id TEXT NOT NULL,seq BIGINT NOT NULL,body BYTEA NOT NULL,chunks BYTEA NOT NULL,PRIMARY KEY(id,seq))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_template (digest BYTEA PRIMARY KEY,body BYTEA NOT NULL)",
      ],
    ],
    "schema",
  );
  return {
    sql: { ...sql, dialect: "postgres" as const },
    gates: postgresGates(sql, prefix),
    harness: () => postgresHarness(sql, prefix),
  };
}

function postgresGates(sql: Contracts.SqlHost, prefix: string): Contracts.GateShardHost {
  const query = async (statement: Contracts.Statement, access: Contracts.SqlAccess = "read") =>
    (await sql.transaction("log", "gates", [statement], access))[0]!;
  const shard: Contracts.GateShard = {
    async claim({ id }) {
      const rows = await query(
        [
          `INSERT INTO alchemy_nc_head VALUES ($1,1,0,0)
        ON CONFLICT (id) DO UPDATE SET epoch=alchemy_nc_head.epoch+1 RETURNING epoch,tail,root`,
          prefix + id,
        ],
        "write",
      );
      return head(rows[0]!);
    },
    async tip({ id }) {
      const [row] = await query([
        `SELECT epoch,tail,root,substring(body FROM octet_length(body)-7)
        FROM alchemy_nc_head h LEFT JOIN alchemy_nc_gate g ON g.id=h.id AND g.seq=h.tail WHERE h.id=$1`,
        prefix + id,
      ]);
      if (!row) return null;
      const check =
        row[3] === null ? null : new DataView(binary(row[3]).buffer).getBigUint64(0, true);
      return { head: head(row), check };
    },
    async live({ id }) {
      const rows = await query([
        `SELECT epoch,tail,root,body FROM alchemy_nc_head h
        LEFT JOIN alchemy_nc_gate g ON g.id=h.id AND g.seq BETWEEN h.root AND h.tail WHERE h.id=$1 ORDER BY g.seq`,
        prefix + id,
      ]);
      if (!rows.length) return { head: { epoch: 0, last: 0, root: 0 }, gates: [] };
      return {
        head: head(rows[0]!),
        gates: rows.flatMap((row) => (row[3] === null ? [] : [binary(row[3])])),
      };
    },
    async append({ session, epoch, seq, head: previous, compaction, gate, chunks }) {
      if (seq !== previous.last + 1 || previous.epoch !== epoch)
        throw new Error("Invalid gate sequence");
      // The writer's epoch and previous tail must both match in the same statement as the insert.
      const [row] = await query(
        [
          `WITH advanced AS (
        UPDATE alchemy_nc_head SET tail=$3,root=CASE WHEN $4::boolean THEN $3 ELSE root END
        WHERE id=$1 AND epoch=$2 AND tail=$5 RETURNING id,epoch,tail,root
      ), stored AS (
        INSERT INTO alchemy_nc_gate SELECT id,tail,$6::bytea,$7::bytea FROM advanced
      ) SELECT epoch,tail,root FROM advanced`,
          prefix + session.id,
          epoch,
          seq,
          String(compaction),
          previous.last,
          gate.slice().buffer,
          chunks.slice().buffer,
        ],
        "write",
      );
      if (row) return { status: "committed", head: head(row) };
      const tip = await shard.tip(session);
      if (!tip) throw new Error("Missing Nanocode session head");
      return { status: "fenced", head: tip.head };
    },
    async chunks({ session, keys }) {
      const parts = new Map<number, ReturnType<typeof unpack>>();
      for (const { seq } of keys) {
        if (parts.has(seq)) continue;
        const [row] = await query([
          "SELECT chunks FROM alchemy_nc_gate WHERE id=$1 AND seq=$2",
          prefix + session.id,
          seq,
        ]);
        parts.set(seq, unpack(binary(row?.[0])));
      }
      return keys.map(({ seq, ord, hash }) => {
        const part = parts.get(seq)?.[ord];
        if (!part || !Buffer.from(hash).equals(part.hash))
          throw new Error("Nanocode chunk digest mismatch");
        return part.body;
      });
    },
    async putTemplate({ digest, body }) {
      await query(
        [
          "INSERT INTO alchemy_nc_template VALUES ($1,$2) ON CONFLICT DO NOTHING",
          digest.slice().buffer,
          body.slice().buffer,
        ],
        "write",
      );
    },
    async template(digest) {
      const [row] = await query([
        "SELECT body FROM alchemy_nc_template WHERE digest=$1",
        digest.slice().buffer,
      ]);
      return row ? binary(row[0]) : null;
    },
  };
  return { shards: 1, namespace: { getByName: () => shard } };
}

// A harness owns its metadata and all session logs together. Lock the owner
// row through commit so a takeover cannot race an old checkpoint or deletion.
async function postgresHarness(sql: Contracts.SqlHost, prefix: string) {
  // The earlier layout used one schema per entity and one table per session.
  // Opening it as an empty harness could replay external work.
  const [legacy] = await sql.transaction(
    "store",
    "layout",
    [
      [
        "SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname=COALESCE($1, current_schema()) AND tablename='alchemy_nc_writer'",
        prefix ? "alchemy_nc_" + prefix.slice(0, 48) : null,
      ],
    ],
    "read",
  );
  if (legacy?.length)
    throw new StorageError({
      cause: new Error(
        "Legacy Nanocode harness found. Migrate the stored sessions before opening this harness.",
      ),
    });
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
        "CREATE TABLE IF NOT EXISTS alchemy_nc_calls (session TEXT NOT NULL, id TEXT NOT NULL, turn TEXT, name TEXT, context TEXT, receipt TEXT, PRIMARY KEY(session,id))",
      ],
      [
        "CREATE TABLE IF NOT EXISTS alchemy_nc_inbox (session TEXT NOT NULL, rowid BIGSERIAL, id TEXT NOT NULL, prompt TEXT, model TEXT, PRIMARY KEY(session,id))",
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
  const owned: Contracts.SqlHost = {
    ...sql,
    dialect: "postgres",
    sole_writer: true,
    async transaction(kind, operation, statements, access, reach) {
      if (access === "read") return sql.transaction(kind, operation, statements, access, reach);
      const results = await sql.transaction(kind, operation, [check, ...statements], access, reach);
      return results.slice(1);
    },
  };
  return { sql: owned, gates: postgresGates(owned, prefix), prefix };
}
