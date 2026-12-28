import { splitSqliteStatements } from "@alchemy.run/sql/SqlFile";

type Kind =
  | "pragma"
  | "createTable"
  | "createIndex"
  | "createTrigger"
  | "createView"
  | "analyzeSchema"
  | "analyzePost"
  | "insert"
  | "deleteSequence"
  | "deleteStats"
  | "alterTable"
  | "transaction"
  | "other";

interface ParsedStatement {
  kind: Kind;
  sql: string;
  /** ASCII-folded target table for `CREATE TABLE` and `INSERT`. */
  table?: string;
  /** ASCII-folded foreign-key parents referenced by a `CREATE TABLE`. */
  parents?: string[];
}

const isIdentStart = (c: string) => /[A-Za-z_\u0080-\uFFFF]/.test(c);
const isIdentChar = (c: string) => /[A-Za-z0-9_$\u0080-\uFFFF]/.test(c);
// SQLite folds ASCII letters only; `K` and the Kelvin sign are distinct names.
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const asciiUpper = (s: string) => s.replace(/[a-z]/g, (c) => c.toUpperCase());

const skipTrivia = (sql: string, i: number): number => {
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else {
      break;
    }
  }
  return i;
};

const readQuoted = (sql: string, i: number): { value: string; end: number } | undefined => {
  const open = sql[i];
  if (open === "[") {
    const end = sql.indexOf("]", i + 1);
    if (end === -1) return { value: sql.slice(i + 1), end: sql.length };
    return { value: sql.slice(i + 1, end), end: end + 1 };
  }
  if (open === '"' || open === "`" || open === "'") {
    let value = "";
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === open) {
        if (sql[j + 1] === open) {
          value += open;
          j += 2;
          continue;
        }
        return { value, end: j + 1 };
      }
      value += sql[j];
      j++;
    }
    return { value, end: sql.length };
  }
  return undefined;
};

const readIdentifier = (sql: string, i: number): { value: string; end: number } | undefined => {
  i = skipTrivia(sql, i);
  if (i >= sql.length) return undefined;
  const c = sql[i];
  if (c === '"' || c === "`" || c === "'" || c === "[") {
    return readQuoted(sql, i);
  }
  if (!isIdentStart(c)) return undefined;
  let j = i + 1;
  while (j < sql.length && isIdentChar(sql[j])) j++;
  return { value: sql.slice(i, j), end: j };
};

const readQualifiedIdentifier = (
  sql: string,
  i: number,
): { value: string; end: number } | undefined => {
  const first = readIdentifier(sql, i);
  if (!first) return undefined;
  const j = skipTrivia(sql, first.end);
  if (sql[j] === ".") {
    const second = readIdentifier(sql, j + 1);
    if (second) return second;
  }
  return first;
};

const readKeyword = (sql: string, i: number): { value: string; end: number } | undefined => {
  i = skipTrivia(sql, i);
  if (i >= sql.length || !isIdentStart(sql[i])) return undefined;
  let j = i + 1;
  while (j < sql.length && isIdentChar(sql[j])) j++;
  return { value: asciiUpper(sql.slice(i, j)), end: j };
};

const skipIfNotExists = (sql: string, i: number): number => {
  const kw = readKeyword(sql, i);
  if (kw?.value !== "IF") return i;
  const not = readKeyword(sql, kw.end);
  if (not?.value !== "NOT") return i;
  const exists = readKeyword(sql, not.end);
  if (exists?.value !== "EXISTS") return i;
  return exists.end;
};

const scanReferences = (sql: string): string[] => {
  const parents: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const q = readQuoted(sql, i);
      i = q ? q.end : i + 1;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < sql.length && isIdentChar(sql[j])) j++;
      const word = asciiUpper(sql.slice(i, j));
      if (word === "REFERENCES") {
        const target = readQualifiedIdentifier(sql, j);
        if (target) {
          parents.push(asciiLower(target.value));
          i = target.end;
          continue;
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return parents;
};

const parseStatement = (raw: string): ParsedStatement => {
  const sql = raw.trim();
  const first = readKeyword(sql, 0);
  if (!first) return { kind: "other", sql };

  switch (first.value) {
    case "PRAGMA":
      return { kind: "pragma", sql };
    case "ALTER": {
      const table = readKeyword(sql, first.end);
      return table?.value === "TABLE" ? { kind: "alterTable", sql } : { kind: "other", sql };
    }
    case "BEGIN":
    case "COMMIT":
    case "END":
    case "SAVEPOINT":
    case "RELEASE":
    case "ROLLBACK":
      return { kind: "transaction", sql };
    case "ANALYZE": {
      const target = readQualifiedIdentifier(sql, first.end);
      const folded = target ? asciiLower(target.value) : undefined;
      return folded === undefined || folded === "sqlite_schema" || folded === "sqlite_master"
        ? { kind: "analyzeSchema", sql }
        : { kind: "analyzePost", sql };
    }
    case "INSERT":
    case "REPLACE": {
      let i = first.end;
      if (first.value === "INSERT") {
        const maybeOr = readKeyword(sql, i);
        if (maybeOr?.value === "OR") {
          const conflict = readKeyword(sql, maybeOr.end);
          if (conflict) i = conflict.end;
        }
      }
      const into = readKeyword(sql, i);
      if (into?.value !== "INTO") return { kind: "other", sql };
      const target = readQualifiedIdentifier(sql, into.end);
      if (!target) return { kind: "other", sql };
      return { kind: "insert", sql, table: asciiLower(target.value) };
    }
    case "DELETE": {
      const from = readKeyword(sql, first.end);
      if (from?.value !== "FROM") return { kind: "other", sql };
      const target = readQualifiedIdentifier(sql, from.end);
      if (!target) return { kind: "other", sql };
      const folded = asciiLower(target.value);
      if (folded === "sqlite_sequence") return { kind: "deleteSequence", sql };
      if (folded === "sqlite_stat1" || folded === "sqlite_stat3" || folded === "sqlite_stat4") {
        return { kind: "deleteStats", sql };
      }
      return { kind: "other", sql };
    }
    case "CREATE": {
      let i = first.end;
      for (;;) {
        const kw = readKeyword(sql, i);
        if (!kw) return { kind: "other", sql };
        if (
          kw.value === "TEMP" ||
          kw.value === "TEMPORARY" ||
          kw.value === "VIRTUAL" ||
          kw.value === "UNIQUE"
        ) {
          i = kw.end;
          continue;
        }
        if (kw.value === "TABLE") {
          const after = skipIfNotExists(sql, kw.end);
          const name = readQualifiedIdentifier(sql, after);
          if (!name) return { kind: "other", sql };
          return {
            kind: "createTable",
            sql,
            table: asciiLower(name.value),
            parents: scanReferences(sql),
          };
        }
        if (kw.value === "INDEX") return { kind: "createIndex", sql };
        if (kw.value === "TRIGGER") return { kind: "createTrigger", sql };
        if (kw.value === "VIEW") return { kind: "createView", sql };
        return { kind: "other", sql };
      }
    }
    default:
      return { kind: "other", sql };
  }
};

const endsWithLineComment = (sql: string): boolean => {
  let i = 0;
  let lastWasLineComment = false;
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      lastWasLineComment = true;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      lastWasLineComment = false;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const q = readQuoted(sql, i);
      i = q ? q.end : i + 1;
      lastWasLineComment = false;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < sql.length && isIdentChar(sql[j])) j++;
      i = j;
      lastWasLineComment = false;
      continue;
    }
    i++;
    lastWasLineComment = false;
  }
  return lastWasLineComment;
};

const emit = (sql: string): string => (endsWithLineComment(sql) ? `${sql}\n;` : `${sql};`);

const isDeferPragma = (statement: ParsedStatement): boolean => {
  if (statement.kind !== "pragma") return false;
  const kw = readKeyword(statement.sql, 0);
  if (kw?.value !== "PRAGMA") return false;
  const name = readQualifiedIdentifier(statement.sql, kw.end);
  return name !== undefined && asciiLower(name.value) === "defer_foreign_keys";
};

const topoOrder = (tables: string[], edges: Map<string, Set<string>>): string[] => {
  const nodes = [...tables];
  const nodeSet = new Set(nodes);
  const deps = new Map<string, Set<string>>();
  for (const t of nodes) deps.set(t, new Set());
  for (const [child, parents] of edges) {
    if (!nodeSet.has(child)) continue;
    for (const p of parents) {
      if (p !== child && nodeSet.has(p)) deps.get(child)!.add(p);
    }
  }
  const placed = new Set<string>();
  const ordered: string[] = [];
  const remaining = () => nodes.filter((t) => !placed.has(t));
  const ready = (t: string) => [...deps.get(t)!].every((p) => placed.has(p));

  while (placed.size < nodes.length) {
    const next = nodes.find((t) => !placed.has(t) && ready(t));
    if (next !== undefined) {
      ordered.push(next);
      placed.add(next);
      continue;
    }
    // No ready node: pick the first remaining node that participates in a
    // cycle (an SCC of size > 1), not a dependent of the cycle.
    const rem = remaining();
    const remSet = new Set(rem);
    let cycleNode: string | undefined;
    for (const start of rem) {
      const seen = new Set<string>();
      const stack = [...deps.get(start)!].filter((p) => remSet.has(p));
      let found = false;
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === start) {
          found = true;
          break;
        }
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const p of deps.get(cur)!) {
          if (remSet.has(p)) stack.push(p);
        }
      }
      if (found) {
        cycleNode = start;
        break;
      }
    }
    const pick = cycleNode ?? rem[0]!;
    ordered.push(pick);
    placed.add(pick);
  }
  return ordered;
};

/**
 * Reorder a D1 export dump so it can be imported into an empty database with
 * foreign keys enforced.
 *
 * D1's export interleaves each table's `CREATE TABLE` with its `INSERT`s in
 * an order that does not respect foreign keys, so replaying it can fail with
 * `no such table: main.<parent>` or `FOREIGN KEY constraint failed`. This
 * helper emits the dump in phases:
 *
 * 1. pragmas (with `PRAGMA defer_foreign_keys=TRUE` before the data)
 * 2. `CREATE TABLE` statements in their original order
 * 3. `ANALYZE sqlite_schema` (synthesized when `sqlite_stat*` rows exist)
 * 4. `ALTER TABLE` statements
 * 5. `INSERT`s grouped by table in foreign-key parent-first order
 * 6. `sqlite_sequence` restore (`DELETE` + inserts)
 * 7. `sqlite_stat*` rows
 * 8. indexes, triggers and views in their original relative order
 * 9. other statements, with transaction control stripped
 *
 * Assumes the input is a D1 export (or a dump shaped like one). It is not a
 * general SQL rewriter:
 * - Foreign-key cycles are broken deterministically, but rows in a cycle may
 *   still fail across D1's chunked import transactions, where
 *   `defer_foreign_keys` resets at each commit.
 * - A parent key that is unique only through a separate
 *   `CREATE UNIQUE INDEX` is created after the rows, so SQLite reports
 *   `foreign key mismatch` when child rows are inserted.
 * - `CREATE TABLE AS SELECT`, `DROP` and `WITH ... INSERT` are not emitted by
 *   D1's export and are not reordered specially.
 */
export const reorderD1Dump = (input: string): string => {
  const sql = input.replace(/^\uFEFF/, "");
  const statements = splitSqliteStatements(sql).map(parseStatement);
  if (statements.length === 0) return "";

  const pragmas = statements.filter((s) => s.kind === "pragma");
  const createTables = statements.filter((s) => s.kind === "createTable");
  const analyzeSchema = statements.filter((s) => s.kind === "analyzeSchema");
  const alters = statements.filter((s) => s.kind === "alterTable");
  const inserts = statements.filter((s) => s.kind === "insert");
  const deleteSequence = statements.filter((s) => s.kind === "deleteSequence");
  const postSchema = statements.filter(
    (s) => s.kind === "createIndex" || s.kind === "createTrigger" || s.kind === "createView",
  );

  // Table graph from CREATE TABLE statements.
  const tableOrder: string[] = [];
  const tableSet = new Set<string>();
  const edges = new Map<string, Set<string>>();
  for (const ct of createTables) {
    if (!ct.table) continue;
    if (!tableSet.has(ct.table)) {
      tableSet.add(ct.table);
      tableOrder.push(ct.table);
    }
    const parents = edges.get(ct.table) ?? new Set<string>();
    for (const p of ct.parents ?? []) parents.add(p);
    edges.set(ct.table, parents);
  }
  const orderedTables = topoOrder(tableOrder, edges);

  const sequenceInserts = inserts.filter((s) => s.table === "sqlite_sequence");
  const statInserts = inserts.filter(
    (s) => s.table === "sqlite_stat1" || s.table === "sqlite_stat3" || s.table === "sqlite_stat4",
  );
  const dataInserts = inserts.filter(
    (s) =>
      s.table !== "sqlite_sequence" &&
      s.table !== "sqlite_stat1" &&
      s.table !== "sqlite_stat3" &&
      s.table !== "sqlite_stat4",
  );

  const byTable = new Map<string, ParsedStatement[]>();
  for (const ins of dataInserts) {
    const key = ins.table ?? "";
    const list = byTable.get(key) ?? [];
    list.push(ins);
    byTable.set(key, list);
  }
  const dataOrder: string[] = [];
  for (const t of orderedTables) if (byTable.has(t)) dataOrder.push(t);
  for (const key of byTable.keys()) if (!tableSet.has(key)) dataOrder.push(key);

  // Keep leading pragmas at the top. A `defer_foreign_keys` pragma that was
  // not leading (for example, one synthesized by a previous pass) stays
  // before the data so reordering is idempotent.
  const leadingPragmas: ParsedStatement[] = [];
  const trailingPragmas: ParsedStatement[] = [];
  let seenNonPragma = false;
  for (const s of statements) {
    if (s.kind !== "pragma") {
      seenNonPragma = true;
      continue;
    }
    if (seenNonPragma) trailingPragmas.push(s);
    else leadingPragmas.push(s);
  }
  const leadingDefer = leadingPragmas.find(isDeferPragma);
  const trailingDefer = trailingPragmas.find(isDeferPragma);
  const topPragmas = pragmas.filter((p) => leadingPragmas.includes(p) || !isDeferPragma(p));
  const deferBeforeData = leadingDefer
    ? undefined
    : (trailingDefer?.sql ?? "PRAGMA defer_foreign_keys=TRUE");

  const out: string[] = [];

  // 1. Pragmas.
  for (const p of topPragmas) out.push(emit(p.sql));

  // 2. Schema: CREATE TABLEs in original order, ANALYZE sqlite_schema, ALTER TABLE.
  for (const ct of createTables) out.push(emit(ct.sql));
  for (const a of analyzeSchema) out.push(emit(a.sql));
  if (statInserts.length > 0 && analyzeSchema.length === 0) {
    out.push("ANALYZE sqlite_schema;");
  }
  for (const a of alters) out.push(emit(a.sql));

  // 3. Defer foreign keys before the data.
  if (deferBeforeData !== undefined) out.push(emit(deferBeforeData));

  // 4. Data: inserts grouped by table in foreign-key parent-first order.
  for (const t of dataOrder) {
    for (const ins of byTable.get(t) ?? []) out.push(emit(ins.sql));
  }

  // 5. Sequence: DELETE FROM sqlite_sequence + sequence inserts.
  if (deleteSequence.length > 0 || sequenceInserts.length > 0) {
    if (deleteSequence.length > 0) {
      for (const d of deleteSequence) out.push(emit(d.sql));
    } else {
      out.push("DELETE FROM sqlite_sequence;");
    }
    for (const ins of sequenceInserts) out.push(emit(ins.sql));
  }

  // 6. Stats: DELETE FROM sqlite_stat*, stat inserts, ANALYZE post, in original order.
  for (const s of statements) {
    if (
      s.kind === "deleteStats" ||
      (s.kind === "insert" &&
        (s.table === "sqlite_stat1" || s.table === "sqlite_stat3" || s.table === "sqlite_stat4")) ||
      s.kind === "analyzePost"
    ) {
      out.push(emit(s.sql));
    }
  }

  // 7. Post-data schema: indexes, triggers, views in original relative order.
  for (const s of postSchema) out.push(emit(s.sql));

  // 8. Other statements (transaction control dropped).
  for (const s of statements) {
    if (s.kind !== "other") continue;
    out.push(emit(s.sql));
  }

  return out.length === 0 ? "" : out.join("\n") + "\n";
};
