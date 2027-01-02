#!/usr/bin/env node
/**
 * Auth0 service audit — the Auth0 port of `scripts/audit-service.ts`.
 *
 * Auth0's distilled SDK is one service module per release stage: the
 * generally available Management API operations in
 * `submodules/distilled/packages/auth0/src/services/auth0.ts`, and the Early
 * Access ones in `src/unstable-services/auth0.ts`. The classification of every
 * operation lives in `processes/Auth0/catalog/operations.json` (resource
 * lifecycle, binding, event source, or internal with a reason). This script:
 *
 * 1. reads both distilled modules and lists every operation with its HTTP
 *    method and path;
 * 2. compares them with `operations.json`: unclassified operations, stale
 *    entries, entries that name no resource or binding;
 * 3. scans `packages/auth0/src` for resources (`Resource<...>("Auth0.<Name>")`, `Platform("Auth0.<Name>")`)
 *    and bindings (`Binding.Service<...>("Auth0.<Name>")`), and lists the
 *    in-scope ones still missing, the ones built but still marked `missing`,
 *    and the ones built but not cataloged;
 * 4. checks that each `processes/Auth0/catalog/<area>.md` operations table
 *    and the `INDEX.md` rows match `operations.json`.
 *
 * Usage:
 *   node scripts/audit-auth0-service.ts                 # summary
 *   node scripts/audit-auth0-service.ts users clients   # only these areas
 *   node scripts/audit-auth0-service.ts --json          # machine-readable report
 *   node scripts/audit-auth0-service.ts --write         # regenerate the catalog tables and INDEX rows
 *
 * Exits with 1 when an operation is unclassified, an entry is stale or
 * invalid, or (without `--write`) a catalog table is out of sync.
 */
import * as fs from "node:fs";
import * as path from "node:path";

type Category = "resource-lifecycle" | "binding" | "event-source" | "internal";

interface DistilledOperation {
  operation: string;
  module: "ga" | "ea";
  method: string;
  path: string;
}

interface ClassifiedOperation {
  operation: string;
  module: "ga" | "ea";
  area: string;
  method: string;
  path: string;
  scopes: string[];
  category: Category;
  resource?: string;
  role?: string;
  binding?: string;
  eventSource?: string;
  reason?: string;
}

interface ResourceEntry {
  area: string;
  kind: "resource" | "singleton" | "runtime";
  status: string;
  wave: string;
  priority: string;
  notes?: string;
}

interface BindingEntry {
  area: string;
  boundTo: string;
  status: string;
  wave: string;
  notes?: string;
}

interface RowEntry {
  kind: string;
  name: string;
  area: string;
  status: string;
  wave: string;
  notes?: string;
}

interface Catalog {
  skill: string;
  operations: ClassifiedOperation[];
  resources: Record<string, ResourceEntry>;
  bindings: Record<string, BindingEntry>;
  rows: RowEntry[];
}

const CATEGORIES: Category[] = ["resource-lifecycle", "binding", "event-source", "internal"];

const repo = path.resolve(import.meta.dirname, "..");
const distilled = path.join(repo, "submodules/distilled/packages/auth0/src");
const modules = {
  ga: path.join(distilled, "services/auth0.ts"),
  ea: path.join(distilled, "unstable-services/auth0.ts"),
} as const;
const catalogDir = path.join(repo, "processes/Auth0/catalog");
const catalogFile = path.join(catalogDir, "operations.json");
const indexFile = path.join(catalogDir, "INDEX.md");
const alchemySrc = path.join(repo, "packages/auth0/src");
const alchemyTests = path.join(repo, "packages/integration-tests/test/Auth0");

const args = process.argv.slice(2);
const takeFlag = (name: string) => {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
};
const asJson = takeFlag("--json");
const write = takeFlag("--write");
const selectedAreas = args;

// ============ Distilled operations ============

const parseModule = (file: string, module: "ga" | "ea"): DistilledOperation[] => {
  const text = fs.readFileSync(file, "utf8");
  // Request schemas carry `T.Http({ method, uri })` and are annotated with
  // their identifier (`<Operation>Request`).
  const http = new Map<string, { method: string; uri: string }>();
  const httpRe =
    /T\.Http\(\{\s*method: "(\w+)",\s*uri: "([^"]+)"[\s\S]*?\.annotate\(\{\s*identifier:\s*"(\w+)",?\s*\}\)/g;
  for (const m of text.matchAll(httpRe)) {
    const lastHttp = m[0].lastIndexOf("T.Http({");
    const inner = m[0].slice(lastHttp).match(/method: "(\w+)",\s*uri: "([^"]+)"/);
    http.set(m[3]!, { method: inner?.[1] ?? m[1]!, uri: inner?.[2] ?? m[2]! });
  }
  const ops: DistilledOperation[] = [];
  const opRe = /^export const (\w+): API\.(?:Paginated)?OperationMethod<\s*(\w+),/gm;
  for (const m of text.matchAll(opRe)) {
    const h = http.get(m[2]!);
    ops.push({ operation: m[1]!, module, method: h?.method ?? "?", path: h?.uri ?? "?" });
  }
  return ops;
};

const distilledOps = [...parseModule(modules.ga, "ga"), ...parseModule(modules.ea, "ea")];

// ============ Catalog ============

const catalog: Catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
const byName = new Map(catalog.operations.map((o) => [o.operation, o]));
const distilledByName = new Map(distilledOps.map((o) => [o.operation, o]));

const unclassified = distilledOps.filter((o) => !byName.has(o.operation));
const stale = catalog.operations.filter((o) => !distilledByName.has(o.operation));
const drift = catalog.operations.flatMap((o) => {
  const d = distilledByName.get(o.operation);
  if (!d) return [];
  const problems: string[] = [];
  if (d.module !== o.module) problems.push(`module ${o.module} -> ${d.module}`);
  if (d.method !== o.method || d.path !== o.path)
    problems.push(`${o.method} ${o.path} -> ${d.method} ${d.path}`);
  return problems.length ? [`${o.operation}: ${problems.join(", ")}`] : [];
});
const invalid = catalog.operations.flatMap((o) => {
  const problems: string[] = [];
  if (!CATEGORIES.includes(o.category)) problems.push(`unknown category ${o.category}`);
  if (o.category === "resource-lifecycle" && !(o.resource && catalog.resources[o.resource]))
    problems.push(`resource ${o.resource} is not in resources`);
  if (o.category === "binding" && !o.binding) problems.push("binding without a name");
  // A lifecycle read that users also call at runtime names its binding too.
  if (o.binding && !catalog.bindings[o.binding])
    problems.push(`binding ${o.binding} is not in bindings`);
  if (o.category === "event-source" && !o.eventSource) problems.push("event source without a name");
  if (o.category === "internal" && !o.reason) problems.push("internal without a reason");
  return problems.length ? [`${o.operation}: ${problems.join(", ")}`] : [];
});

// ============ Alchemy code ============

const walk = (dir: string, out: string[] = []): string[] => {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
};

const implementedResources = new Map<string, string>();
const implementedBindings = new Map<string, string>();
for (const file of walk(alchemySrc)) {
  const text = fs.readFileSync(file, "utf8");
  const rel = path.relative(repo, file);
  // Runtimes are built with core's `Platform("Auth0.<Name>", …)`.
  for (const m of text.matchAll(/\b(?:Resource<\s*\w+\s*>|Platform)\(\s*"Auth0\.(\w+)"/g))
    implementedResources.set(m[1]!, rel);
  for (const m of text.matchAll(/\bBinding\.Service<\s*\w+\s*>(?:\(\))?\(\s*"Auth0\.(\w+)"/g))
    implementedBindings.set(m[1]!, rel);
}
const testFiles = walk(alchemyTests);
const testText = testFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const hasResourceTest = (name: string) =>
  testFiles.some((f) => path.basename(f) === `${name}.test.ts`);
const hasBindingTest = (name: string) => testText.includes(`describe("${name}"`);

const inScope = (status: string) => !status.startsWith("out-of-scope");
const isBlocked = (status: string) => status.startsWith("blocked");

const resourceGaps = Object.entries(catalog.resources).flatMap(([name, r]) => {
  const built = implementedResources.has(name);
  if (!inScope(r.status) || isBlocked(r.status))
    return built ? [`${name}: built but marked ${r.status}`] : [];
  if (!built && r.status !== "missing")
    return [`${name}: marked ${r.status} but no Resource<...>("Auth0.${name}")`];
  if (built && r.status === "missing")
    return [`${name}: built (${implementedResources.get(name)}) but marked missing`];
  if (r.status === "tested" && !hasResourceTest(name))
    return [`${name}: marked tested but no test/Auth0/${name}.test.ts`];
  return [];
});
const bindingGaps = Object.entries(catalog.bindings).flatMap(([name, b]) => {
  const built = implementedBindings.has(name);
  if (!inScope(b.status) || isBlocked(b.status))
    return built ? [`${name}: built but marked ${b.status}`] : [];
  if (!built && b.status !== "missing")
    return [`${name}: marked ${b.status} but no Binding.Service<...>("Auth0.${name}")`];
  if (built && b.status === "missing")
    return [`${name}: built (${implementedBindings.get(name)}) but marked missing`];
  if (b.status === "tested" && !hasBindingTest(name))
    return [`${name}: marked tested but no describe("${name}") in test/Auth0`];
  return [];
});
const missingResources = Object.entries(catalog.resources)
  .filter(
    ([name, r]) => inScope(r.status) && !isBlocked(r.status) && !implementedResources.has(name),
  )
  .map(([name]) => name);
const missingBindings = Object.entries(catalog.bindings)
  .filter(
    ([name, b]) => inScope(b.status) && !isBlocked(b.status) && !implementedBindings.has(name),
  )
  .map(([name]) => name);
const uncatalogedCode = [
  ...[...implementedResources.keys()]
    .filter((n) => !catalog.resources[n])
    .map((n) => `resource ${n}`),
  ...[...implementedBindings.keys()].filter((n) => !catalog.bindings[n]).map((n) => `binding ${n}`),
];

// ============ Catalog tables ============

const cell = (s: string | undefined) => (s ?? "").replace(/\|/g, "\\|");
const opsTable = (area: string) => {
  const rows = catalog.operations
    .filter((o) => o.area === area)
    .sort((a, b) => a.operation.localeCompare(b.operation));
  const lines = [
    "| Operation | EA | Method and path | Scopes | Category | Target | Role or reason |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (o) =>
        `| \`${o.operation}\` | ${o.module === "ea" ? "EA" : ""} | \`${o.method} ${o.path}\` | ${cell(
          o.scopes.join(", "),
        )} | ${o.category} | ${[o.resource, o.binding, o.eventSource].filter(Boolean).join(", ")} | ${cell(
          o.category === "internal" ? o.reason : o.role,
        )} |`,
    ),
  ];
  return lines.join("\n");
};

const scopesOfBinding = (name: string) => [
  ...new Set(
    catalog.operations.filter((o) => o.binding === name).flatMap((o) => o.scopes.slice(0, 1)),
  ),
];

const statusKey = (status: string) => status.split(":")[0]!.trim();

const indexRows = () => {
  const rows: RowEntry[] = [
    ...Object.entries(catalog.resources).map(([name, r]) => ({
      kind: r.kind,
      name: `Auth0.${name}`,
      area: r.area,
      status: r.status,
      wave: r.wave,
      notes: [r.priority, r.notes].filter(Boolean).join("; "),
    })),
    ...Object.entries(catalog.bindings).map(([name, b]) => ({
      kind: "binding",
      name: `Auth0.${name}`,
      area: b.area,
      status: b.status,
      wave: b.wave,
      notes: [`bound to ${b.boundTo}`, `scope ${scopesOfBinding(name).join(", ")}`, b.notes]
        .filter(Boolean)
        .join("; "),
    })),
    ...catalog.rows,
  ];
  const order = [
    "scaffold",
    "runtime",
    "singleton",
    "resource",
    "event-source",
    "binding",
    "bindings-module",
    "workflow-engine",
    "example",
    "docs",
    "distilled",
    "out-of-scope",
  ];
  rows.sort(
    (a, b) =>
      ((order.indexOf(a.kind) + 100) % 100) - ((order.indexOf(b.kind) + 100) % 100) ||
      a.area.localeCompare(b.area) ||
      a.name.localeCompare(b.name),
  );
  return rows;
};

const indexCounts = (rows: RowEntry[]) => {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[statusKey(r.status)] = (counts[statusKey(r.status)] ?? 0) + 1;
  const byKind: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    byKind[r.kind] ??= {};
    byKind[r.kind]![statusKey(r.status)] = (byKind[r.kind]![statusKey(r.status)] ?? 0) + 1;
  }
  const statuses = ["missing", "implemented", "tested", "blocked", "out-of-scope"];
  const lines = [
    `Rows: ${rows.length}. ${statuses.map((s) => `${s}: ${counts[s] ?? 0}`).join(" · ")}`,
    "",
    `| Kind | ${statuses.join(" | ")} |`,
    `| --- | ${statuses.map(() => "---").join(" | ")} |`,
    ...Object.entries(byKind).map(
      ([kind, c]) => `| ${kind} | ${statuses.map((s) => c[s] ?? 0).join(" | ")} |`,
    ),
  ];
  return lines.join("\n");
};

const indexTable = (rows: RowEntry[]) =>
  [
    "| Kind | Name | Area | Status | Wave | Notes |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.kind} | ${r.name} | ${r.area} | ${cell(r.status)} | ${r.wave} | ${cell(r.notes)} |`,
    ),
  ].join("\n");

const replaceBlock = (text: string, marker: string, body: string) => {
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const i = text.indexOf(start);
  const j = text.indexOf(end);
  if (i === -1 || j === -1) return undefined;
  return `${text.slice(0, i + start.length)}\n${body}\n${text.slice(j)}`;
};

const areas = [...new Set(catalog.operations.map((o) => o.area))].sort();
const catalogDrift: string[] = [];
const writeOrCheck = (file: string, next: string | undefined, label: string) => {
  if (next === undefined) {
    catalogDrift.push(`${label}: missing marker block`);
    return;
  }
  const current = fs.readFileSync(file, "utf8");
  if (current === next) return;
  if (write) fs.writeFileSync(file, next);
  else catalogDrift.push(`${label}: out of sync (run with --write)`);
};
for (const area of areas) {
  const file = path.join(catalogDir, `${area}.md`);
  if (!fs.existsSync(file)) {
    catalogDrift.push(`${area}.md: missing`);
    continue;
  }
  writeOrCheck(
    file,
    replaceBlock(fs.readFileSync(file, "utf8"), "operations", opsTable(area)),
    `${area}.md`,
  );
}
if (fs.existsSync(indexFile)) {
  const rows = indexRows();
  let text: string | undefined = fs.readFileSync(indexFile, "utf8");
  text = text && replaceBlock(text, "counts", indexCounts(rows));
  text = text && replaceBlock(text, "rows", indexTable(rows));
  writeOrCheck(indexFile, text, "INDEX.md");
  const first = fs.readFileSync(indexFile, "utf8").split("\n")[0];
  if (first !== `Skill: ${catalog.skill}`)
    catalogDrift.push(`INDEX.md: first line is not "Skill: ${catalog.skill}"`);
} else catalogDrift.push("INDEX.md: missing");

// ============ Output ============

const scoped = (o: { area: string }) =>
  selectedAreas.length === 0 || selectedAreas.includes(o.area);
const count = <T>(items: T[], key: (t: T) => string) => {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
};
const ops = catalog.operations.filter(scoped);
const report = {
  distilled: {
    ga: distilledOps.filter((o) => o.module === "ga").length,
    ea: distilledOps.filter((o) => o.module === "ea").length,
  },
  classified: ops.length,
  byCategory: count(ops, (o) => o.category),
  byArea: Object.fromEntries(
    areas
      .filter((a) => scoped({ area: a }))
      .map((a) => [
        a,
        count(
          ops.filter((o) => o.area === a),
          (o) => o.category,
        ),
      ]),
  ),
  unclassified: unclassified.map((o) => `${o.operation} (${o.module}) ${o.method} ${o.path}`),
  stale: stale.map((o) => o.operation),
  drift,
  invalid,
  resources: {
    cataloged: Object.keys(catalog.resources).length,
    implemented: implementedResources.size,
    missing: missingResources.filter((n) => scoped(catalog.resources[n]!)),
    gaps: resourceGaps,
  },
  bindings: {
    cataloged: Object.keys(catalog.bindings).length,
    implemented: implementedBindings.size,
    missing: missingBindings.filter((n) => scoped(catalog.bindings[n]!)),
    gaps: bindingGaps,
  },
  uncatalogedCode,
  catalogDrift,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const list = (title: string, items: string[], max = 20) => {
    console.log(`${title}: ${items.length}`);
    for (const item of items.slice(0, max)) console.log(`  - ${item}`);
    if (items.length > max) console.log(`  … ${items.length - max} more (--json for all)`);
  };
  console.log(
    `Distilled operations: ${report.distilled.ga} GA + ${report.distilled.ea} EA = ${report.distilled.ga + report.distilled.ea}`,
  );
  console.log(
    `Classified${selectedAreas.length ? ` (${selectedAreas.join(", ")})` : ""}: ${report.classified}`,
  );
  for (const c of CATEGORIES) console.log(`  ${c}: ${report.byCategory[c] ?? 0}`);
  list("Unclassified operations", report.unclassified);
  list("Stale catalog entries", report.stale);
  list("Method/path/module drift", report.drift);
  list("Invalid entries", report.invalid);
  console.log(
    `Resources: ${report.resources.implemented} implemented of ${report.resources.cataloged} cataloged`,
  );
  list("  missing (in scope, not blocked)", report.resources.missing, 10);
  list("  index gaps", report.resources.gaps);
  console.log(
    `Bindings: ${report.bindings.implemented} implemented of ${report.bindings.cataloged} cataloged`,
  );
  list("  missing (in scope, not blocked)", report.bindings.missing, 10);
  list("  index gaps", report.bindings.gaps);
  list("Built but not cataloged", report.uncatalogedCode);
  list(write ? "Catalog problems after --write" : "Catalog drift", report.catalogDrift);
}

const failed =
  unclassified.length + stale.length + invalid.length + (write ? 0 : catalogDrift.length) > 0;
process.exit(failed ? 1 : 0);
