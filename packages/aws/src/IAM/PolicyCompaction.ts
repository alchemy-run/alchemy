import { stableValue } from "alchemy/Util/stable";
import type { PolicyStatement } from "./Policy.ts";

/**
 * How far a policy was compacted. Each level includes the ones before it, and
 * every level grants exactly what the statements as written grant.
 *
 * - `as-written`: the statements as given.
 * - `merged`: duplicates removed, and statements that differ only in their
 *   resources (or only in their actions) merged into one.
 * - `unlabeled`: `Sid`s dropped too, which lets grants be regrouped freely.
 * - `scalar`: one-item lists written as a string.
 * - `pruned`: `Allow` grants that a wildcard in the same policy already
 *   covers removed.
 *
 * Up to `scalar` the policy lists the same grants, only grouped and written
 * differently. `pruned` is the one level that removes any.
 */
export type PolicyCompactionLevel = "as-written" | "merged" | "unlabeled" | "scalar" | "pruned";

const levels: readonly PolicyCompactionLevel[] = [
  "as-written",
  "merged",
  "unlabeled",
  "scalar",
  "pruned",
];

/** From `scalar` on, one-item lists are written as strings. */
const scalars = (level: PolicyCompactionLevel) => level === "scalar" || level === "pruned";

export interface FittedPolicy {
  /** Whether the document fits the budget. */
  fits: boolean;
  /** The level the document was compacted to: the lowest one that fits. */
  level: PolicyCompactionLevel;
  /** The policy document, or `undefined` when there are no statements. */
  document: string | undefined;
  /** The document's size, as IAM counts it. */
  sizeBytes: number;
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

const sanitizeSid = (sid: string | undefined) => sid?.replace(/[^A-Za-z0-9]+/g, "") || undefined;

const list = (value: string | readonly string[] | undefined): string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : [...value];

const sortedSet = (values: Iterable<string>) => [...new Set(values)].sort();

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A key under which two values are equal exactly when the values are: JSON
 * with object keys sorted. Nothing is dropped or joined on a separator, so no
 * two different values can share a key, whatever characters they hold.
 */
const exactKey = (value: unknown) => JSON.stringify(stableValue(value));

/**
 * A statement in the form compaction works on: the grants are
 * `actions × resources`, under `context` (everything else that decides when
 * the statement applies: its effect, condition and principals).
 */
interface Cell {
  context: string;
  rest: Omit<PolicyStatement, "Sid" | "Action" | "Resource">;
  sid: string | undefined;
  actions: string[];
  resources: string[];
}

interface Parsed {
  cells: Cell[];
  /** Statements compaction never touches, e.g. ones with `NotAction`. */
  opaque: PolicyStatement[];
}

/**
 * Only plain `Action` + `Resource` statements are compacted. One with
 * `NotAction`, `NotResource` or `NotPrincipal` grants by exclusion, where
 * adding to a list removes permissions, so those pass through untouched.
 */
const parse = (statements: readonly PolicyStatement[]): Parsed => {
  const cells: Cell[] = [];
  const opaque = new Map<string, PolicyStatement>();
  for (const statement of statements) {
    const { Sid, Action, Resource, ...unordered } = statement;
    // Key order must not decide what is rendered.
    const rest = stableValue(unordered) as Cell["rest"];
    const actions = sortedSet(list(Action));
    const resources = sortedSet(list(Resource));
    if (
      actions.length === 0 ||
      resources.length === 0 ||
      rest.NotAction !== undefined ||
      rest.NotResource !== undefined ||
      rest.NotPrincipal !== undefined
    ) {
      const kept = { ...statement, Sid: sanitizeSid(Sid) };
      opaque.set(exactKey(kept), kept);
      continue;
    }
    cells.push({ context: exactKey(rest), rest, sid: sanitizeSid(Sid), actions, resources });
  }
  return { cells, opaque: [...opaque.values()] };
};

/**
 * Merge cells that share a context and one whole side: with the same
 * actions, their resources are united (and the other way round). The union
 * grants `A × (R1 ∪ R2) = (A × R1) ∪ (A × R2)`: exactly what the two granted.
 */
const mergeBy = (cells: readonly Cell[], same: "actions" | "resources"): Cell[] => {
  const other = same === "actions" ? "resources" : "actions";
  const groups = new Map<string, { cell: Cell; united: Set<string> }>();
  for (const cell of cells) {
    const key = exactKey([cell.context, cell[same]]);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { cell, united: new Set(cell[other]) });
      continue;
    }
    for (const value of cell[other]) group.united.add(value);
    // Sids grant nothing; keep one, chosen independently of input order.
    if (cell.sid !== undefined && (group.cell.sid === undefined || cell.sid < group.cell.sid)) {
      group.cell = { ...group.cell, sid: cell.sid };
    }
  }
  return [...groups.values()].map(({ cell, united }) => ({ ...cell, [other]: sortedSet(united) }));
};

/** Merge both ways, starting with `first`, until nothing merges any more. */
const mergeUntilStable = (cells: readonly Cell[], first: "actions" | "resources"): Cell[] => {
  const second = first === "actions" ? "resources" : "actions";
  let current = [...cells];
  for (;;) {
    const next = mergeBy(mergeBy(current, first), second);
    if (next.length === current.length) return next;
    current = next;
  }
};

/**
 * Regroup the grants from scratch: split every cell into single grants, then
 * give each action (or each resource) one cell holding everything granted
 * with it. The grants are the same set; only their grouping changes. Sids
 * can't follow a grant through this, so it is used only once they're dropped.
 */
const regroup = (cells: readonly Cell[], by: "actions" | "resources"): Cell[] => {
  const other = by === "actions" ? "resources" : "actions";
  const groups = new Map<string, { cell: Cell; value: string; united: Set<string> }>();
  for (const cell of cells) {
    for (const value of cell[by]) {
      const key = exactKey([cell.context, value]);
      const group = groups.get(key);
      if (group === undefined) groups.set(key, { cell, value, united: new Set(cell[other]) });
      else for (const each of cell[other]) group.united.add(each);
    }
  }
  return [...groups.values()].map(({ cell, value, united }): Cell => ({
    ...cell,
    sid: undefined,
    actions: by === "actions" ? [value] : sortedSet(united),
    resources: by === "resources" ? [value] : sortedSet(united),
  }));
};

const hasWildcard = (pattern: string) => pattern.includes("*") || pattern.includes("?");

/**
 * Whether every string the glob `inner` matches is matched by the glob
 * `outer` too. `inner`'s own wildcards are treated as symbols: only a `*` in
 * `outer` can stand for a `*` in `inner`, so a `true` holds for every string.
 */
const globCovers = (outer: string, inner: string): boolean => {
  // Positions (i, j) where outer[i..] is known not to cover inner[j..].
  const failed = new Set<number>();
  const width = inner.length + 1;
  const covers = (i: number, j: number): boolean => {
    if (i === outer.length) return j === inner.length;
    const key = i * width + j;
    if (failed.has(key)) return false;
    const symbol = outer[i]!;
    let result: boolean;
    if (symbol === "*") {
      result = covers(i + 1, j) || (j < inner.length && covers(i, j + 1));
    } else if (j === inner.length) {
      result = false;
    } else if (symbol === "?") {
      result = inner[j] !== "*" && covers(i + 1, j + 1);
    } else {
      result = inner[j] === symbol && inner[j] !== "?" && covers(i + 1, j + 1);
    }
    if (!result) failed.add(key);
    return result;
  };
  return covers(0, 0);
};

/**
 * Whether the pattern `outer` matches everything the pattern `inner` does.
 * It errs on the side of `false`, since a wrong `true` would drop a grant:
 *
 * - A bare `*` matches everything; an identical pattern covers itself.
 * - A pattern with a policy variable (`${aws:username}`) is covered only by
 *   those two: what it matches isn't known until a request arrives.
 * - Otherwise both are compared colon-segment by colon-segment, and must
 *   have the same number of segments. IAM's simulator lets a wildcard match
 *   across a `:`, while its documentation says it can't span ARN segments;
 *   a segment-wise cover holds under either rule.
 */
const patternCovers = (outer: string, inner: string): boolean => {
  if (outer === inner || outer === "*") return true;
  if (!hasWildcard(outer)) return false;
  if (outer.includes("$") || inner.includes("$")) return false;
  const outerSegments = outer.split(":");
  const innerSegments = inner.split(":");
  return (
    outerSegments.length === innerSegments.length &&
    outerSegments.every((segment, index) => globCovers(segment, innerSegments[index]!))
  );
};

/** Action names are case-insensitive; resources are compared as written. */
const foldAction = (action: string) => action.toLowerCase();

/** One side of a cell, indexed to answer "does anything here cover this pattern?". */
const coverIndex = (patterns: readonly string[], fold: (pattern: string) => string) => {
  const folded = patterns.map(fold);
  const exact = new Set(folded);
  const wildcards = folded.filter(hasWildcard);
  return (pattern: string) => {
    const target = fold(pattern);
    return exact.has(target) || wildcards.some((wildcard) => patternCovers(wildcard, target));
  };
};

const identity = (pattern: string) => pattern;

const sides = [
  { side: "actions", other: "resources", fold: foldAction, otherFold: identity },
  { side: "resources", other: "actions", fold: identity, otherFold: foldAction },
] as const;

/**
 * Wildcard reasoning is applied to `Allow` statements only. There, a wrong
 * answer could at worst drop a grant. Dropping part of a `Deny` would widen
 * access, so a `Deny` is only ever merged, never pruned.
 */
const prunable = (cell: Cell) => cell.rest.Effect === "Allow";

/**
 * Remove grants that another grant in the same context already covers, such
 * as `arn:…:queue/orders` beside `*`, or `s3:GetObject` beside `s3:*`.
 *
 * Grants are removed one at a time, and each removal is justified by grants
 * still present at that moment, so two patterns that cover each other never
 * both go.
 */
const prune = (cells: readonly Cell[]): Cell[] => {
  const live = cells.map((cell) => ({
    ...cell,
    actions: [...cell.actions],
    resources: [...cell.resources],
    // Rebuilt whenever the cell changes.
    covers: undefined as
      | { actions: (pattern: string) => boolean; resources: (pattern: string) => boolean }
      | undefined,
  }));
  type Live = (typeof live)[number];
  const coversOf = (cell: Live) =>
    (cell.covers ??= {
      actions: coverIndex(cell.actions, foldAction),
      resources: coverIndex(cell.resources, identity),
    });
  const byContext = new Map<string, Live[]>();
  for (const cell of live) {
    if (!prunable(cell)) continue;
    const group = byContext.get(cell.context);
    if (group === undefined) byContext.set(cell.context, [cell]);
    else group.push(cell);
  }
  for (const group of byContext.values()) {
    for (const cell of group) {
      for (const { side, other, fold } of sides) {
        // Only a wildcard, or the same name in another case, can cover a
        // sibling: look at those alone, so a long plain list stays cheap.
        const folded = new Map<string, number>();
        for (const each of cell[side]) folded.set(fold(each), (folded.get(fold(each)) ?? 0) + 1);
        if (
          !cell[side].some(hasWildcard) &&
          folded.size === cell[side].length &&
          group.length === 1
        ) {
          continue;
        }
        // Removals below replace `cell[side]`, so this walks the list as it was.
        for (const pattern of cell[side]) {
          const target = fold(pattern);
          // Covered by another pattern on the same list of this cell.
          const sibling =
            folded.get(target)! > 1 ||
            cell[side].some(
              (each) => each !== pattern && hasWildcard(each) && patternCovers(fold(each), target),
            );
          // Or by another cell that covers this pattern and all of this
          // cell's other side: that cell alone grants `pattern × cell[other]`.
          const covered =
            sibling ||
            group.some(
              (candidate) =>
                candidate !== cell &&
                candidate.actions.length > 0 &&
                candidate.resources.length > 0 &&
                coversOf(candidate)[side](pattern) &&
                cell[other].every(coversOf(candidate)[other]),
            );
          if (!covered) continue;
          cell[side] = cell[side].filter((each) => each !== pattern);
          folded.set(target, folded.get(target)! - 1);
          cell.covers = undefined;
          // With nothing left on one side the cell grants nothing, so its
          // other side needs no cover.
          if (cell[side].length === 0) break;
        }
        if (cell[side].length === 0) break;
      }
    }
  }
  return live
    .filter((cell) => cell.actions.length > 0 && cell.resources.length > 0)
    .map(({ covers: _covers, ...cell }) => cell);
};

const statementOf = (cell: Cell, sids: boolean): PolicyStatement => ({
  ...(sids && cell.sid !== undefined ? { Sid: cell.sid } : {}),
  Effect: cell.rest.Effect,
  Action: cell.actions,
  Resource: cell.resources,
  ...Object.fromEntries(Object.entries(cell.rest).filter(([key]) => key !== "Effect")),
});

/** IAM rejects a policy in which two statements share a `Sid`. */
const withUniqueSids = (statements: readonly PolicyStatement[]): PolicyStatement[] => {
  const counts = new Map<string, number>();
  for (const { Sid } of statements) {
    if (Sid !== undefined) counts.set(Sid, (counts.get(Sid) ?? 0) + 1);
  }
  return statements.map((statement) =>
    statement.Sid !== undefined && counts.get(statement.Sid)! > 1
      ? { ...statement, Sid: undefined }
      : statement,
  );
};

/** A fixed statement order, so the same grants always render the same document. */
const canonical = (statements: readonly PolicyStatement[]): PolicyStatement[] =>
  withUniqueSids(statements)
    .map((statement) => [JSON.stringify(statement), statement] as const)
    .sort(([a], [b]) => compare(a, b))
    .map(([, statement]) => statement);

const render = (statements: readonly PolicyStatement[], scalars = false): string | undefined =>
  statements.length === 0
    ? undefined
    : JSON.stringify({
        Version: "2012-10-17",
        Statement: scalars
          ? statements.map((statement) => ({
              ...statement,
              // IAM reads `["x"]` and `"x"` as the same value.
              ...(statement.Action?.length === 1 ? { Action: statement.Action[0] } : {}),
              ...(Array.isArray(statement.Resource) && statement.Resource.length === 1
                ? { Resource: statement.Resource[0] }
                : {}),
            }))
          : statements,
      });

const grantKey = (context: string, action: string, resource: string) =>
  exactKey([context, action, resource]);

/**
 * Whether `candidate` grants exactly what `original` does, checked
 * independently of how `candidate` was produced:
 *
 * - **Nothing added**: every action/resource pair of `candidate` is written
 *   in one statement of `original` with the same context.
 * - **Nothing lost**: every pair of `original` is still in `candidate`, or
 *   (`wildcards: true`, `Allow` statements only) is covered there by a
 *   wildcard.
 *
 * Compaction discards any result that fails this, so a defect in a merge can
 * make a policy larger but never broader.
 */
export const policyGrantsPreserved = (
  original: readonly PolicyStatement[],
  candidate: readonly PolicyStatement[],
  options: { wildcards?: boolean } = {},
): boolean => {
  const before = parse(original);
  const after = parse(candidate);
  const opaqueKeys = (parsed: Parsed) =>
    exactKey(
      sortedSet(parsed.opaque.map((statement) => exactKey({ ...statement, Sid: undefined }))),
    );
  if (opaqueKeys(before) !== opaqueKeys(after)) return false;

  const written = new Set<string>();
  for (const cell of before.cells) {
    for (const action of cell.actions) {
      for (const resource of cell.resources) written.add(grantKey(cell.context, action, resource));
    }
  }
  const kept = new Set<string>();
  for (const cell of after.cells) {
    for (const action of cell.actions) {
      for (const resource of cell.resources) {
        const key = grantKey(cell.context, action, resource);
        if (!written.has(key)) return false;
        kept.add(key);
      }
    }
  }
  if (kept.size === written.size) return true;
  if (options.wildcards !== true) return false;

  const indexes = after.cells.filter(prunable).map((cell) => ({
    context: cell.context,
    action: coverIndex(cell.actions, foldAction),
    resource: coverIndex(cell.resources, identity),
  }));
  return before.cells.every((cell) =>
    cell.actions.every((action) =>
      cell.resources.every(
        (resource) =>
          kept.has(grantKey(cell.context, action, resource)) ||
          indexes.some(
            (index) =>
              index.context === cell.context && index.action(action) && index.resource(resource),
          ),
      ),
    ),
  );
};

/** The statements as the bindings wrote them, with sanitized, unique `Sid`s. */
const asWritten = (statements: readonly PolicyStatement[]): PolicyStatement[] =>
  withUniqueSids(
    statements.map((statement) => ({ ...statement, Sid: sanitizeSid(statement.Sid) })),
  );

/** The smallest of the valid ways to compact `statements` to `level`. */
const compactTo = (
  statements: readonly PolicyStatement[],
  level: Exclude<PolicyCompactionLevel, "as-written">,
): PolicyStatement[] => {
  const { cells, opaque } = parse(statements);
  const sids = level === "merged";
  const pruning = level === "pruned";
  const start = pruning ? prune(mergeUntilStable(cells, "actions")) : cells;
  // Different merge orders reach different results; try each and keep the smallest.
  const attempts: Cell[][] = [
    mergeUntilStable(start, "actions"),
    mergeUntilStable(start, "resources"),
    ...(sids
      ? []
      : [
          mergeUntilStable(regroup(start, "actions"), "resources"),
          mergeUntilStable(regroup(start, "resources"), "actions"),
        ]),
  ];
  let best: { statements: PolicyStatement[]; size: number } | undefined;
  for (const attempt of attempts) {
    const cleaned = pruning ? mergeUntilStable(prune(attempt), "actions") : attempt;
    const candidate = canonical([
      ...cleaned.map((cell) => statementOf(cell, sids)),
      ...opaque.map((statement) => (sids ? statement : { ...statement, Sid: undefined })),
    ]);
    if (!policyGrantsPreserved(statements, candidate, { wildcards: pruning })) continue;
    const size = byteLength(render(candidate, scalars(level)) ?? "");
    if (best === undefined || size < best.size) best = { statements: candidate, size };
  }
  // Unreachable unless a merge is defective: fall back to what was written.
  return best?.statements ?? asWritten(statements);
};

/**
 * Policy statements compacted without changing what they grant: duplicates
 * removed, and statements that differ only in their resources (or only in
 * their actions) merged into one. Statements under different conditions or
 * effects never merge, and ones with `NotAction` / `NotResource` are left
 * as they are.
 *
 * `level` goes further, still without changing a grant: `"unlabeled"` drops
 * `Sid`s and regroups grants freely, and `"pruned"` also removes grants a
 * wildcard in the same policy covers.
 */
export const compactPolicyStatements = (
  statements: readonly PolicyStatement[],
  level: "merged" | "unlabeled" | "pruned" = "merged",
): PolicyStatement[] => compactTo(statements, level);

/**
 * What it takes to confirm a pruned policy lost nothing: `existing` is the
 * `Allow` part of the pruned policy, and each of `removed` holds grants that
 * pruning took out of it. Pruning is right exactly when `existing` already
 * allows everything every `removed` document does, which is the question
 * IAM Access Analyzer's `CheckNoNewAccess` answers.
 *
 * `Deny` statements are left out of both: pruning never touches one, and the
 * pruned policy holds the same ones as the original, grant for grant. Every
 * document stays within `maxLength`, the most Access Analyzer accepts.
 *
 * `undefined` when the pruned policy is itself over `maxLength`, so it can't
 * be checked. `removed` is empty when pruning removed nothing.
 */
export const prunedPolicyEvidence = (
  statements: readonly PolicyStatement[],
  maxLength = 10_000,
): { existing: string; removed: string[] } | undefined => {
  const allowed = (statement: PolicyStatement) => statement.Effect === "Allow";
  const pruned = compactTo(statements, "pruned").filter(allowed);
  const kept = new Set<string>();
  for (const cell of parse(pruned).cells) {
    for (const action of cell.actions) {
      for (const resource of cell.resources) kept.add(grantKey(cell.context, action, resource));
    }
  }
  const lost: PolicyStatement[] = [];
  for (const cell of parse(statements).cells) {
    if (!prunable(cell)) continue;
    for (const action of cell.actions) {
      const resources = cell.resources.filter(
        (resource) => !kept.has(grantKey(cell.context, action, resource)),
      );
      if (resources.length > 0) {
        lost.push(statementOf({ ...cell, actions: [action], resources }, false));
      }
    }
  }
  const existing = render(pruned, true) ?? "";
  if (existing.length > maxLength) return undefined;

  // Regrouped to need fewer documents, then split wherever one is too long.
  const removed: string[] = [];
  let batch: PolicyStatement[] = [];
  const flush = () => {
    if (batch.length > 0) removed.push(render(batch)!);
    batch = [];
  };
  const add = (statement: PolicyStatement): boolean => {
    if (render([...batch, statement])!.length <= maxLength) {
      batch.push(statement);
      return true;
    }
    if (batch.length > 0) {
      flush();
      return add(statement);
    }
    // One statement too long by itself: halve its resources, which grants
    // the same between the two halves.
    const resources = list(statement.Resource);
    if (resources.length < 2) return false;
    const middle = Math.ceil(resources.length / 2);
    return (
      add({ ...statement, Resource: resources.slice(0, middle) }) &&
      add({ ...statement, Resource: resources.slice(middle) })
    );
  };
  for (const statement of compactTo(lost, "unlabeled")) {
    if (!add(statement)) return undefined;
  }
  flush();
  return { existing, removed };
};

const fitFrom = (
  statements: readonly PolicyStatement[],
  budgetBytes: number,
  from: number,
  smallerThan: number,
  through: PolicyCompactionLevel = "pruned",
): FittedPolicy | undefined => {
  let last: FittedPolicy | undefined;
  for (const level of levels.slice(from, levels.indexOf(through) + 1)) {
    const document =
      level === "as-written"
        ? render(asWritten(statements))
        : render(compactTo(statements, level), scalars(level));
    const sizeBytes = byteLength(document ?? "");
    if (sizeBytes >= smallerThan) continue;
    last = { fits: sizeBytes <= budgetBytes, level, document, sizeBytes };
    if (last.fits) return last;
  }
  return last;
};

/**
 * The policy document for `statements` that fits `budgetBytes`, compacted
 * only as far as it takes: statements that fit as written are left exactly
 * as written. No level grants anything the statements as written don't.
 *
 * When nothing fits, `fits` is `false` and the result is the smallest
 * document found. `through` stops at a level: `"scalar"` is the last one
 * that keeps every grant as written.
 */
export const fitPolicyStatements = (
  statements: readonly PolicyStatement[],
  budgetBytes: number,
  through: PolicyCompactionLevel = "pruned",
): FittedPolicy =>
  fitFrom(statements, budgetBytes, 0, Number.POSITIVE_INFINITY, through) ?? {
    fits: true,
    level: "as-written",
    document: undefined,
    sizeBytes: 0,
  };

/**
 * The next document after `previous` on the way to a smaller policy: the
 * first further level that is smaller than it and fits `budgetBytes`, or
 * `undefined` when compacting further gains nothing. For when IAM rejects a
 * document that fit the budget, because other policies use the role's quota.
 */
export const fitPolicyStatementsFurther = (
  statements: readonly PolicyStatement[],
  budgetBytes: number,
  previous: FittedPolicy,
): FittedPolicy | undefined => {
  const next = fitFrom(
    statements,
    budgetBytes,
    levels.indexOf(previous.level) + 1,
    previous.sizeBytes,
  );
  return next?.fits === true ? next : undefined;
};
