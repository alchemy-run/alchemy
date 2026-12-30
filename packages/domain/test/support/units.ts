/**
 * Tests other people wrote, taken apart into rules the engine can be held to.
 *
 * A test of test262 or of `effect` is a run of statements: some set things up, and some
 * say what must be so (`assert.sameValue(a, b)`, `deepStrictEqual(a, b)`, `if (x) throw`).
 * Each thing a test says becomes a unit: a function that runs what was set up before it,
 * then that one check, and gives `true` where the check holds.
 *
 * A unit says nothing by itself. It is run in Node first, and only one Node says is `true`
 * is held against the engine, which has to say the same or say it did not run it. So what
 * is changed on the way (`var` written as `let`, a `throw` as a `return`) cannot let a
 * wrong answer through: a unit the change broke is one Node no longer says is true.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

const children = (node: Node): ReadonlyArray<Node> =>
  Object.values(node).flatMap((value) =>
    Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [],
  );

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "MethodDefinition",
]);

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** A piece of the source with some of it written otherwise. */
const rewritten = (
  source: string,
  from: number,
  to: number,
  edits: ReadonlyArray<Edit>,
): string => {
  let out = "";
  let at = from;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    if (edit.start < at || edit.end > to) continue;
    out += source.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + source.slice(at, to);
};

/** `var` written as `let`, everywhere under a node. */
const lets = (node: Node, out: Array<Edit>): void => {
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    out.push({ start: node.start, end: node.start + 3, text: "let" });
  }
  for (const child of children(node)) lets(child, out);
};

/** Each `throw` under a node that is not inside a function of its own, as a `return false`. */
const returns = (node: Node, out: Array<Edit>): void => {
  if (FUNCTIONS.has(node.type)) return;
  if (node.type === "ThrowStatement") {
    out.push({ start: node.start, end: node.end, text: "return false;" });
    return;
  }
  for (const child of children(node)) returns(child, out);
};

/** Whether a statement does nothing but throw: `{ throw ... }`. */
const onlyThrows = (node: Node | undefined): boolean => {
  if (node === undefined) return false;
  if (node.type === "ThrowStatement") return true;
  if (node.type !== "BlockStatement") return false;
  const body = node.body as ReadonlyArray<Node>;
  return body.length > 0 && body.every(onlyThrows);
};

/** What a call is of, as it is written: `assert.sameValue`, `deepStrictEqual`. */
const calleeOf = (call: Node): string | undefined => {
  const callee = call.callee as Node;
  if (callee.type === "Identifier") return callee.name as string;
  if (callee.type === "MemberExpression" && callee.computed !== true) {
    const object = callee.object as Node;
    const property = callee.property as Node;
    if (object.type === "Identifier" && property.type === "Identifier") {
      return `${object.name as string}.${property.name as string}`;
    }
  }
  return undefined;
};

/** The names a check is written with that this file gives it: see `preamble`. */
const SAME = "__same";
const DEEP = "__deep";
const LIST = "__list";

/**
 * A statement that says something must be so, as the statement that gives `false` where it
 * is not. Nothing for a statement that sets something up, and `"left"` for one that says
 * something no unit is made of: that a call throws, or what a test runner's own `expect` says.
 */
const checked = (source: string, statement: Node): string | undefined | "left" => {
  if (statement.type === "IfStatement" && statement.alternate == null) {
    if (!onlyThrows(statement.consequent as Node)) return undefined;
    const edits: Array<Edit> = [];
    lets(statement, edits);
    returns(statement, edits);
    return rewritten(source, statement.start, statement.end, edits);
  }
  if (statement.type !== "ExpressionStatement") return undefined;
  const call = statement.expression as Node;
  if (call.type !== "CallExpression") return undefined;
  const name = calleeOf(call);
  if (name === undefined) return undefined;
  const given = (call.arguments as ReadonlyArray<Node>).map((argument) =>
    source.slice(argument.start, argument.end),
  );
  const [a, b] = given;
  const fails = (holds: string) => `if (!(${holds})) return false;`;
  switch (name) {
    case "assert":
    case "assertTrue":
    case "assert.isTrue":
    case "Assert.isTrue":
      return a === undefined ? "left" : fails(`(${a}) === true`);
    case "assertFalse":
    case "assert.isFalse":
    case "Assert.isFalse":
      return a === undefined ? "left" : fails(`(${a}) === false`);
    case "assert.sameValue":
    case "strictEqual":
    case "assert.strictEqual":
    // `effect/testing` compares with Object.is, as SAME does.
    case "Assert.strictEquals":
      return b === undefined ? "left" : fails(`${SAME}(${a}, ${b})`);
    case "assert.notSameValue":
    case "notStrictEqual":
    case "assert.notStrictEqual":
      return b === undefined ? "left" : fails(`!${SAME}(${a}, ${b})`);
    case "assert.compareArray":
      return b === undefined ? "left" : fails(`${LIST}(${a}, ${b})`);
    case "deepStrictEqual":
    case "assert.deepStrictEqual":
    case "assertEquals":
      return b === undefined ? "left" : fails(`${DEEP}(${a}, ${b})`);
    case "notDeepStrictEqual":
    case "assert.notDeepStrictEqual":
      return b === undefined ? "left" : fails(`!${DEEP}(${a}, ${b})`);
    case "assertSome":
    case "Assert.some":
      return b === undefined ? "left" : fails(`${DEEP}(${a}, __Option.some(${b}))`);
    case "assertNone":
    case "Assert.isNone":
      return a === undefined ? "left" : fails(`${DEEP}(${a}, __Option.none())`);
    case "assertSuccess":
    case "Assert.success":
      return b === undefined ? "left" : fails(`${DEEP}(${a}, __Result.succeed(${b}))`);
    case "assertFailure":
    case "Assert.failure":
      return b === undefined ? "left" : fails(`${DEEP}(${a}, __Result.fail(${b}))`);
    case "assertUndefined":
      return a === undefined ? "left" : fails(`(${a}) === undefined`);
    case "assertDefined":
      return a === undefined ? "left" : fails(`(${a}) !== undefined`);
    case "throws":
    case "doesNotThrow":
    case "throwsAsync":
    case "assert.throws":
    case "Assert.throws":
    case "assert.doesNotThrow":
    case "assertInstanceOf":
    case "assertInclude":
    case "assertMatch":
    case "fail":
    case "assert.fail":
    case "expect":
    case "verifyProperty":
      return "left";
    default:
      return name.startsWith("expect") ? "left" : undefined;
  }
};

/** Every name written in a piece of code: more than it reads, and never less. */
const namesIn = (text: string): ReadonlySet<string> =>
  new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? []);

/** The names a statement declares. */
const declaredBy = (statement: Node): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const pattern = (node: Node | undefined): void => {
    if (node === undefined || node === null) return;
    if (node.type === "Identifier") out.push(node.name as string);
    else for (const child of children(node)) if (child.type !== "Literal") pattern(child);
  };
  if (statement.type === "VariableDeclaration") {
    for (const declarator of statement.declarations as ReadonlyArray<Node>)
      pattern(declarator.id as Node);
  } else if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") {
    pattern(statement.id as Node | undefined);
  }
  return out;
};

/** Something a file declares for its tests, with the names it gives and the ones it is written with. */
interface Shared {
  readonly text: string;
  readonly declares: ReadonlyArray<string>;
  readonly names: ReadonlySet<string>;
}

/** What a unit needs of what its file declares: what it names, and what those name in turn. */
const needed = (shared: ReadonlyArray<Shared>, body: string): ReadonlyArray<string> => {
  const wanted = new Set(namesIn(body));
  const kept = new Array<boolean>(shared.length).fill(false);
  // Something declared later may be named by something declared before it: go round
  // until nothing more is taken.
  for (let changed = true; changed;) {
    changed = false;
    shared.forEach((one, at) => {
      if (kept[at] || !one.declares.some((name) => wanted.has(name))) return;
      kept[at] = true;
      changed = true;
      for (const name of one.names) wanted.add(name);
    });
  }
  return shared.filter((_, at) => kept[at]).map((one) => one.text);
};

/** A statement of types alone: nothing runs it. */
const typesOnly = (statement: Node): boolean =>
  statement.type === "TSTypeAliasDeclaration" ||
  statement.type === "TSInterfaceDeclaration" ||
  (statement.type === "ExportNamedDeclaration" && statement.exportKind === "type");

/** A statement that sets something up, as a unit runs it. */
const setUp = (source: string, statement: Node): string => {
  const edits: Array<Edit> = [];
  lets(statement, edits);
  const text = rewritten(source, statement.start, statement.end, edits);
  // A function declared is one the engine reads as a function given a name.
  if (statement.type === "FunctionDeclaration") {
    return `const ${(statement.id as Node).name as string} = ${text};`;
  }
  return text;
};

export interface Unit {
  /** Where it is from: `addition/S11.6.1_A3.1_T1.1.js#2`. */
  readonly name: string;
  /** The body of a function that gives `true` where the check holds. */
  readonly body: string;
}

/**
 * The units of a run of statements: one for each check among them, with what was set up
 * before it. `before` is what every unit of the run starts with.
 */
export const unitsOf = (
  source: string,
  statements: ReadonlyArray<Node>,
  name: string,
  shared: ReadonlyArray<Shared> = [],
): ReadonlyArray<Unit> => {
  const out: Array<Unit> = [];
  const made: Array<string> = [];
  for (const statement of statements) {
    if (typesOnly(statement)) continue;
    const check = checked(source, statement);
    if (check === "left") continue;
    if (check === undefined) {
      made.push(setUp(source, statement));
      continue;
    }
    const own = `${made.join("\n")}\n${check}`;
    out.push({
      name: `${name}#${out.length + 1}`,
      body: `${[...needed(shared, own), own].join("\n")}\nreturn true;`,
    });
  }
  return out;
};

/** A file as its statements, or nothing where it does not parse. */
export const parsed = (
  file: string,
  source: string,
  strict = false,
): ReadonlyArray<Node> | undefined => {
  try {
    // A model is a module: what a script lets by (a name declared twice, an octal) it does not.
    const made = parseSync(
      file,
      source,
      strict ? { showSemanticErrors: true, sourceType: "module" } : {},
    );
    if (made.errors.length > 0) return undefined;
    return (made.program as unknown as { readonly body: ReadonlyArray<Node> }).body;
  } catch {
    return undefined;
  }
};

/** Whether a unit is code a model can hold: it parses as the body of a function of TypeScript. */
export const holds = (unit: Unit, script = false): boolean => {
  if (parsed("unit.ts", `const unit = () => {\n${unit.body}\n};`, true) === undefined) return false;
  if (!script) return true;
  // A script is also what the language's own reader takes it for: one it refuses is none.
  try {
    // oxlint-disable-next-line no-new-func -- only read, never called: whether it parses
    new Function(`"use strict";\n${unit.body}`);
    return !/<!--|-->/.test(unit.body);
  } catch {
    return false;
  }
};

/**
 * The units of a file of test262: a script, each of whose statements is run in order.
 * Nothing for a test that says the file must not parse, runs outside strict mode or as a
 * module, waits for something, or leans on more of the harness than `assert`.
 */
export const test262Units = (name: string, source: string): ReadonlyArray<Unit> => {
  const front = /\/\*---([\s\S]*?)---\*\//.exec(source)?.[1] ?? "";
  if (/^\s*negative:/m.test(front)) return [];
  if (/flags:\s*\[[^\]]*(noStrict|async|module|raw|CanBlock)/.test(front)) return [];
  const includes = /includes:\s*\[([^\]]*)\]/.exec(front)?.[1] ?? "";
  const leans = includes
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "" && one !== "compareArray.js");
  if (leans.length > 0 || /^\s*includes:\s*$/m.test(front)) return [];
  const statements = parsed(name, source);
  return statements === undefined ? [] : unitsOf(source, statements, name);
};

/** Every `it(name, () => { ... })` under a node, with the statements around it that set things up. */
const cases = (
  source: string,
  statements: ReadonlyArray<Node>,
  around: ReadonlyArray<Shared>,
  path: string,
  out: Array<Unit>,
): void => {
  const before = [...around];
  for (const statement of statements) {
    const call =
      statement.type === "ExpressionStatement" ? (statement.expression as Node) : undefined;
    const name = call?.type === "CallExpression" ? calleeOf(call) : undefined;
    const given = (call?.arguments as ReadonlyArray<Node> | undefined) ?? [];
    const title = given[0]?.type === "Literal" ? String(given[0].value) : "";
    const run = given[given.length - 1];
    const body =
      run !== undefined &&
      FUNCTIONS.has(run.type) &&
      (run.body as Node | undefined)?.type === "BlockStatement"
        ? ((run.body as Node).body as ReadonlyArray<Node>)
        : undefined;
    if ((name === "describe" || name === "describe.concurrent") && body !== undefined) {
      cases(source, body, before, `${path} > ${title}`, out);
    } else if ((name === "it" || name === "test") && body !== undefined && run!.async !== true) {
      out.push(...unitsOf(source, body, `${path} > ${title}`, before));
    } else if (
      statement.type !== "ImportDeclaration" &&
      call === undefined &&
      !typesOnly(statement)
    ) {
      // What a file declares for its tests: a unit starts with what it names of it.
      const text = setUp(source, statement);
      before.push({ text, declares: declaredBy(statement), names: namesIn(text) });
    }
  }
};

/** The units of a file of `effect`'s own tests, and the modules of `effect` it imports. */
export const effectUnits = (
  name: string,
  source: string,
): { readonly imports: ReadonlyArray<string>; readonly units: ReadonlyArray<Unit> } => {
  const statements = parsed(`${name}.ts`, source);
  if (statements === undefined) return { imports: [], units: [] };
  const imports = statements
    .filter(
      (statement) =>
        statement.type === "ImportDeclaration" &&
        statement.importKind !== "type" &&
        /^effect($|\/)/.test(String((statement.source as Node).value)) &&
        // Its assertions are written here as the checks they make: the module is not needed.
        String((statement.source as Node).value) !== "effect/testing",
    )
    .map((statement) => source.slice(statement.start, statement.end));
  const units: Array<Unit> = [];
  cases(source, statements, [], name, units);
  return { imports, units };
};

/** What every unit is written with: written once, at the top of a generated model. */
export const preamble = `import * as __Equal from "effect/Equal";
import * as __Option from "effect/Option";
import * as __Result from "effect/Result";
const ${SAME} = (a, b) => (a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b);
const ${DEEP} = (a, b) => __Equal.equals(a, b);
const ${LIST} = (a, b) => a.length === b.length && a.every((item, at) => ${SAME}(item, b[at]));
`;

/** A set of tests kept by someone else, at the one commit the engine is held to. */
export interface Corpus {
  readonly name: string;
  /** The repository on GitHub: `tc39/test262`. */
  readonly repository: string;
  readonly commit: string;
  /** The directories of it that are read. */
  readonly directories: ReadonlyArray<string>;
}

/**
 * Where a corpus is on this machine, fetched the first time it is asked for. It is kept
 * beside the package's dependencies, by its commit: another commit is another directory.
 */
export const fetched = (corpus: Corpus): string => {
  const cache = fileURLToPath(new URL("../../node_modules/.cache/conformance/", import.meta.url));
  const home = path.join(cache, `${corpus.name}-${corpus.commit}`);
  // What was fetched is what is asked for now: a directory added since is fetched too.
  const wanted = corpus.directories.join("\n");
  const marker = path.join(home, ".fetched");
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === wanted) return home;
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const archive = path.join(cache, `${corpus.name}-${corpus.commit}.tar.gz`);
  execFileSync(
    "curl",
    [
      "--fail",
      "--silent",
      "--show-error",
      "--location",
      "--retry",
      "3",
      "--output",
      archive,
      `https://codeload.github.com/${corpus.repository}/tar.gz/${corpus.commit}`,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  // The archive holds one directory, named for the repository and the commit.
  const top = `${corpus.repository.split("/")[1]}-${corpus.commit}`;
  execFileSync(
    "tar",
    [
      "-xzf",
      archive,
      "-C",
      home,
      "--strip-components=1",
      ...corpus.directories.map((directory) => `${top}/${directory}`),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  fs.rmSync(archive, { force: true });
  fs.writeFileSync(marker, wanted);
  return home;
};

/** Every file under a directory, by its path from there. */
export const filesUnder = (directory: string, ending: string): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(path.join(directory, at), { withFileTypes: true })) {
      const next = path.join(at, entry.name);
      if (entry.isDirectory()) walk(next);
      else if (entry.name.endsWith(ending)) out.push(next);
    }
  };
  if (fs.existsSync(directory)) walk("");
  return out.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
};
