import type { CodemodeRunOptions, CodemodeSandboxBase } from "@earendil-works/pi-codemode";
import { parse, type Program as SyntaxTree } from "acorn";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { messageOf } from "alchemy/Util/error";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  manifestOf,
  renderDeclarations,
  type DeclarationForm,
  type DeclaredNamespace,
  type Manifest,
} from "./Declarations.ts";

/** Code mode could not start, or a script's sandbox failed. */
export class CodeModeError extends Data.TaggedError("CodeModeError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const load = <A>(run: () => Promise<A>): Effect.Effect<A, CodeModeError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new CodeModeError({ message: messageOf(cause), cause }),
  });

/**
 * What one program produced: its value, or why it failed, and what it
 * printed. A failure's `message` ends with the frames of its stack that
 * are in the program, each by the line and column the model wrote:
 *
 * ```
 * Cannot read properties of undefined (reading 'name')
 *     at read (program.js:2:29)
 *     at program.js:4:16
 * ```
 */
export type Evaluation =
  | { readonly ok: true; readonly value: unknown; readonly output: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string; readonly output: ReadonlyArray<string> };

/** The tools a script calls, by the name it calls them. A rejection is how a call fails. */
export type ScriptTools = Readonly<Record<string, (args: unknown) => Promise<unknown>>>;

/** A place code mode programs run. */
export interface Evaluator {
  /**
   * Run a script: the body of an async function over `tools`, `console`
   * and `text`. A script that throws is an `Evaluation` that is not `ok`.
   */
  readonly run: (
    script: string,
    tools: ScriptTools,
  ) => Effect.Effect<Evaluation, CodeModeError, RuntimeContext>;
  /**
   * Pi's deterministic VM, where this evaluator is one. Pi runs programs in
   * it through its journal, so a program resumes after a restart.
   */
  readonly vm?: Effect.Effect<CodemodeSandboxBase, CodeModeError, RuntimeContext>;
}

/**
 * Where code mode programs run: a JavaScript sandbox whose only way out is
 * the tools it is handed. Each Layer is one place: an isolate of its own
 * (`AICloudflare.EvalWorkerLoader`), or a QuickJS VM
 * (`AI.EvalQuickJS`, `AICloudflare.EvalQuickJS`).
 */
export class Eval extends Context.Service<Eval, Evaluator>()("AI.Eval") {}

/** An evaluator over Pi's QuickJS sandbox: a VM per script, closed when it ends. */
export const quickJSEvaluator = (
  sandbox: Effect.Effect<CodemodeSandboxBase, CodeModeError, RuntimeContext>,
): Evaluator => ({
  vm: sandbox,
  run: (script, tools) =>
    Effect.gen(function* () {
      const vm = yield* sandbox;
      for (const [name, execute] of Object.entries(tools)) vm.registerTool({ name, execute });
      const result = yield* load(() => vm.execute(script)).pipe(
        Effect.ensuring(Effect.promise(() => vm.close().catch(() => undefined))),
      );
      const output = result.output.flatMap((item) => (item.type === "text" ? [item.text] : []));
      return result.ok
        ? { ok: true as const, value: result.value, output }
        : { ok: false as const, message: result.error.message, output };
    }),
});

/** An evaluation as a tool result: what the program printed, then its value or its error. */
export const renderEvaluation = (
  evaluation: Evaluation,
): { readonly text: string; readonly isError: boolean } =>
  evaluation.ok
    ? {
        text: [
          ...evaluation.output,
          ...(evaluation.value === undefined ? [] : [JSON.stringify(evaluation.value)]),
        ].join("\n"),
        isError: false,
      }
    : { text: [...evaluation.output, evaluation.message].join("\n"), isError: true };

const CodeModeTypeId = "~alchemy/AI/CodeMode" as const;

/** Tools a model reaches by writing a program. */
export interface CodeModeGroup<Tools extends ReadonlyArray<unknown> = ReadonlyArray<unknown>> {
  readonly [CodeModeTypeId]: true;
  readonly tools: Tools;
}

export const isCodeMode = (u: unknown): u is CodeModeGroup =>
  typeof u === "object" && u !== null && CodeModeTypeId in u;

/**
 * List tools a model reaches from a program instead of one call at a
 * time. The model writes JavaScript against a TypeScript declaration of
 * each tool, the program runs in a sandbox, and only what it returns
 * reaches the model.
 *
 * A tool outside the group is a direct call. A tool in both is offered
 * both ways. An `AI.McpServer` in the group gives every tool it lists,
 * under the server's name.
 *
 * Provide how programs are written and where they run:
 * `AI.CodeModeAsync` or `AI.CodeModeEffect`, over an `AI.Eval`.
 *
 * In an `AI.Process` prompt, a Domain command or view can appear directly
 * in `AI.CodeMode(...)` or inside an `AI.ToolGroup` passed to it.
 *
 * ### Choosing which tools a program can call
 * **Example:** Files and shell as direct calls, your tools from programs
 * ```typescript
 * const harness = yield* Pi.Harness({
 *   models: [Fast],
 *   tools: [AI.CodingTools, AI.CodeMode(Add, Withdraw)],
 * });
 * ```
 *
 * **Example:** Everything from programs
 * ```typescript
 * const harness = yield* Pi.Harness({
 *   models: [Fast],
 *   tools: [AI.CodeMode(AI.CodingTools, Add, Withdraw)],
 * });
 * ```
 */
export const CodeMode = <const Tools extends ReadonlyArray<unknown>>(
  ...tools: Tools
): CodeModeGroup<Tools> => ({ [CodeModeTypeId]: true, tools });

/** What a model is told, and what its script becomes, for one set of tools. */
export interface Program {
  /** The TypeScript declaration of `tools`. */
  readonly declarations: string;
  /**
   * The script the sandbox runs, around the model's code. A script that
   * fails throws an error whose message says where in the model's code,
   * so every evaluator reports it.
   */
  readonly wrap: (code: string) => string;
}

/** How programs are written. */
export interface Convention {
  readonly form: DeclarationForm;
  /** How to write a program, for the code mode tool's description. */
  readonly intro: string;
  /** The line above the declarations. */
  readonly heading: string;
  /** The declarations of these tools, and the wrapper that gives a script the same names. */
  readonly program: (tools: Omit<DeclaredNamespace, "name">) => Program;
}

/**
 * How a model writes code mode programs, and where they run. Provided by
 * `AI.CodeModeAsync` or `AI.CodeModeEffect` over an `AI.Eval`, or whole
 * by a harness's own code mode (`OpenCode.CodeModeNative`).
 */
export class CodeModeConvention extends Context.Service<
  CodeModeConvention,
  | {
      readonly kind: "shared";
      readonly convention: Effect.Effect<Convention, CodeModeError>;
      readonly evaluator: Evaluator;
    }
  | {
      /** The harness's own code mode, which decides how programs are written and run. */
      readonly kind: "native";
      readonly engine: string;
    }
>()("AI.CodeModeConvention") {}

/** The name a program's own frames are reported under. */
const PROGRAM_FILE = "program.js";

/**
 * Says where in the program a failure happened. A wrapped script starts
 * with the program, so a line of the script is the same line of the
 * program, and two probes measure what the evaluator put in front of it:
 * `first` on the script's first line, `later` on a line of its own.
 *
 * A stack's frames inside the program are kept, by the line and column
 * the model wrote; the wrapper's and the evaluator's frames are dropped.
 */
const LOCATE = String.raw`function __alchemyFrame(stack) {
  const match = /([^\s()]+):(\d+):(\d+)\)?\s*$/m.exec(String(stack));
  return match === null ? undefined : { file: match[1], line: Number(match[2]), column: Number(match[3]) };
}
function __alchemyOrigin(first, later, lines, prefix) {
  const a = __alchemyFrame(first);
  const b = __alchemyFrame(later);
  if (a === undefined || b === undefined || a.file !== b.file) return undefined;
  return { file: a.file, line: a.line - 1, column: a.column - b.column + prefix, lines };
}
function __alchemyTrace(stack, where) {
  return String(stack).split("\n").flatMap((line) => {
    const frame = /^\s+at (?:async )?(?:(.*?) \()?([^\s()]+):(\d+):(\d+)\)?\s*$/.exec(line);
    if (frame === null || frame[2] !== where.file) return [];
    const at = Number(frame[3]) - where.line;
    if (at < 1 || at > where.lines) return [];
    const position = "${PROGRAM_FILE}:" + at + ":" + (at === 1 ? Number(frame[4]) - where.column : Number(frame[4]));
    const name = frame[1] ?? "";
    return [name === "" || name.includes("<anonymous>") || name.includes("__alchemy") ? "    at " + position : "    at " + name + " (" + position + ")"];
  });
}
function __alchemyFailure(error, where) {
  if (where === undefined || error === null || typeof error !== "object" || typeof error.stack !== "string") return error;
  const frames = __alchemyTrace(error.stack, where);
  try {
    error.message = [String(error.message), ...frames].join("\n");
    error.stack = "";
  } catch {}
  return error;
}
function __alchemyAt(error, site) {
  if (error !== null && typeof error === "object") {
    try { error.stack = site.stack; } catch {}
  }
  return error;
}`;

/** The script's first probe, on the line the program starts on. */
const FIRST_PROBE = "const __alchemyFirst = new Error().stack; ";

/** The script's second probe, at the start of a line: the same text as the first. */
const LATER_PROBE = "const __alchemyLater = new Error().stack;";

/** Where the program is in a script that starts with `open` and `lines` lines of it. */
const origin = (open: string, lines: number) =>
  `const __alchemyWhere = __alchemyOrigin(__alchemyFirst, __alchemyLater, ${lines}, ${open.length});`;

const lineCount = (text: string) => text.split("\n").length;

/**
 * Builds `tools` as the declarations describe it: each tool by its path,
 * each failure class beside the tools that declare it. A declared failure
 * reaches the script as an Error whose message is its fields as JSON.
 */
const PRELUDE = `function __alchemyFields(error) {
  if (error === null || typeof error !== "object" || typeof error.message !== "string") return undefined;
  let fields;
  try { fields = JSON.parse(error.message); } catch { return undefined; }
  if (fields === null || typeof fields !== "object" || typeof fields._tag !== "string") return undefined;
  return fields;
}
function __alchemyTools(raw, manifest, lift, makeClass) {
  const root = {};
  const at = (path) => path.reduce((scope, name) => (scope[name] === undefined ? (scope[name] = {}) : scope[name]), root);
  for (const entry of manifest.classes) at(entry.path)[entry.name] = makeClass(entry.tag, entry.name);
  for (const tool of manifest.tools) {
    const scope = at(tool.path.slice(0, -1));
    scope[tool.path[tool.path.length - 1]] = lift(
      (...args) => raw[tool.callAs](...args),
      (error) => {
        const fields = __alchemyFields(error);
        if (fields === undefined) return undefined;
        const declared = scope[tool.failures[fields._tag]];
        if (declared !== undefined) return new declared(fields);
        return Object.assign(new Error(typeof fields.message === "string" ? fields.message : error.message), { name: fields._tag }, fields);
      },
    );
  }
  const freeze = (scope) => {
    for (const value of Object.values(scope)) if (value !== null && typeof value === "object") freeze(value);
    return Object.freeze(scope);
  };
  return freeze(root);
}
${LOCATE}`;

/** A fence a model put around its program, which the input should not have. */
const FENCE = /^\s*```[a-zA-Z]*\n([\s\S]*?)\n```\s*$/;

/** Where a parse stopped, and why, with the line and column taken off the message. */
interface ParseFailure {
  readonly message: string;
  readonly pos: number;
  readonly line: number;
  readonly column: number;
}

const parseFailure = (cause: unknown): ParseFailure => {
  const error = cause as {
    readonly message?: unknown;
    readonly pos?: unknown;
    readonly loc?: { readonly line?: unknown; readonly column?: unknown };
  };
  return {
    message: String(error?.message ?? cause).replace(/ \(\d+:\d+\)$/, ""),
    pos: typeof error?.pos === "number" ? error.pos : 0,
    line: typeof error?.loc?.line === "number" ? error.loc.line : 1,
    column: typeof error?.loc?.column === "number" ? error.loc.column : 0,
  };
};

const parseProgram = (
  code: string,
  sourceType: "module" | "script",
): { readonly program: SyntaxTree } | { readonly failure: ParseFailure } => {
  try {
    return {
      program: parse(code, {
        ecmaVersion: "latest",
        sourceType,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
      }),
    };
  } catch (cause) {
    return { failure: parseFailure(cause) };
  }
};

/** What wraps a body to parse it as one: `yield*` and `return` are legal inside. */
const BODY_PREFIX = "async function* __alchemyBody() {\n";

const nameOf = (node: {
  readonly type: string;
  readonly name?: string;
  readonly value?: unknown;
}) => (node.type === "Identifier" ? node.name! : String(node.value));

/** An exported or imported name as a property key. */
const keyOf = (node: { readonly type: string; readonly name?: string; readonly value?: unknown }) =>
  node.type === "Identifier" ? node.name! : JSON.stringify(node.value);

/**
 * What a module's default export is assigned to. With its `=` it is as
 * wide as `export default`, which it replaces.
 */
const DEFAULT = "__alchemyOut";

/**
 * A program as the body of a function. A program written as a module
 * returns its default export, its imports become lookups, and its other
 * exports plain declarations; any other program is already a body.
 *
 * The program is parsed, so only its own `import` and `export` statements
 * change. Each stays on the lines it was written on, and what replaces
 * `export` is as wide as what it replaces, so a line and column of the
 * body is the same line and column of the program. One that is neither a
 * module nor a body becomes a body that throws the `SyntaxError`, with
 * the line and column in the program.
 */
export const programBody = (
  source: string,
): { readonly body: string; readonly module: boolean } => {
  const { body, module } = bodyOf(source);
  return { body, module };
};

/** `programBody`, and how many lines of the body are the program's own. */
const bodyOf = (
  source: string,
): { readonly body: string; readonly module: boolean; readonly lines: number } => {
  const code = source.replace(FENCE, "$1");
  const parsed = parseProgram(code, "module");
  if ("failure" in parsed) {
    // `yield*` is not legal in a module: the body of a generator parses inside one.
    const body = parseProgram(`${BODY_PREFIX}${code}\n}`, "script");
    if ("program" in body) return { body: code, module: false, lines: lineCount(code) };
    // Whichever reading got further is the one the program meant.
    const failure =
      body.failure.pos - BODY_PREFIX.length > parsed.failure.pos
        ? { ...body.failure, line: body.failure.line - 1 }
        : parsed.failure;
    const message = `${failure.message} (${failure.line}:${failure.column})`;
    // The message says where the program stops; the `throw` is not a line of it.
    return { body: `throw new SyntaxError(${JSON.stringify(message)});`, module: false, lines: 0 };
  }
  const edits: Array<{ readonly start: number; readonly end: number; readonly text: string }> = [];
  /** Replace a statement, keeping the lines it was written on. */
  const replace = (start: number, end: number, text: string) =>
    edits.push({
      start,
      end,
      text: `${text}${"\n".repeat(code.slice(start, end).split("\n").length - 1)}`,
    });
  /** Replace the keywords in front of a declaration, keeping where it starts. */
  const overwrite = (start: number, end: number, text: string) => {
    const written = code.slice(start, end);
    const blank = written.replace(/[^\s]/g, " ");
    // Text wider than the keywords, or keywords over two lines, moves what follows.
    if (text.length > written.length || written.slice(0, text.length).includes("\n")) {
      return replace(start, end, text);
    }
    return edits.push({ start, end, text: `${text}${blank.slice(text.length)}` });
  };
  let module = false;
  for (const node of parsed.program.body) {
    if (node.type === "ImportDeclaration") {
      const from = `__alchemyImport(${JSON.stringify(node.source.value)})`;
      const named = node.specifiers.flatMap((specifier) =>
        specifier.type === "ImportSpecifier"
          ? [
              nameOf(specifier.imported) === specifier.local.name
                ? specifier.local.name
                : `${keyOf(specifier.imported)}: ${specifier.local.name}`,
            ]
          : [],
      );
      const text = [
        ...node.specifiers.flatMap((specifier) =>
          specifier.type === "ImportSpecifier" ? [] : [`const ${specifier.local.name} = ${from};`],
        ),
        ...(named.length > 0 ? [`const { ${named.join(", ")} } = ${from};`] : []),
        ...(node.specifiers.length === 0 ? [`${from};`] : []),
      ].join(" ");
      replace(node.start, node.end, text);
    } else if (node.type === "ExportDefaultDeclaration") {
      module = true;
      const declared = node.declaration;
      if (
        (declared.type === "FunctionDeclaration" || declared.type === "ClassDeclaration") &&
        declared.id != null
      ) {
        // A named declaration keeps its name, which the rest of the program may use.
        overwrite(node.start, declared.start, "");
        edits.push({
          start: node.end,
          end: node.end,
          text: ` ${DEFAULT} = ${declared.id.name};`,
        });
      } else {
        overwrite(node.start, declared.start, `${DEFAULT} =`);
        // A function or class expression ends without one.
        if (code[node.end - 1] !== ";") edits.push({ start: node.end, end: node.end, text: ";" });
      }
    } else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration != null) {
        overwrite(node.start, node.declaration.start, "");
      } else if (node.source != null) {
        replace(node.start, node.end, `__alchemyImport(${JSON.stringify(node.source.value)});`);
      } else {
        const exported = node.specifiers.find(
          (specifier) => nameOf(specifier.exported) === "default",
        );
        if (exported !== undefined) module = true;
        replace(
          node.start,
          node.end,
          exported === undefined ? "" : `${DEFAULT} = ${nameOf(exported.local)};`,
        );
      }
    } else if (node.type === "ExportAllDeclaration") {
      replace(node.start, node.end, `__alchemyImport(${JSON.stringify(node.source.value)});`);
    }
  }
  const body = edits.reduceRight(
    (text, edit) => `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`,
    code,
  );
  const lines = lineCount(code);
  // A `var` is in scope from the body's first line, wherever it is declared.
  return module
    ? { body: `${body}\nvar ${DEFAULT}; return ${DEFAULT};`, module, lines }
    : { body, module, lines };
};

const TOOLS_RULE =
  "- `tools` is declared in the code mode section of the system prompt: call a tool by the path its declaration has (`tools.add`, `tools.github.get_issue`).";

const asyncConvention: Convention = {
  form: "async",
  intro: [
    "Run a JavaScript program that calls other tools. The input is the program's source, with no code fence around it: an ES module whose default export is the result. Top-level `await` works. It runs in a sandbox: no Node, file system, network, timers, or modules to import.",
    "```js\nconst result = await tools.<name>({ ...args });\nexport default result;\n```",
    [
      "- A default export that is a function is called, and a promise is awaited. The body of an async function that ends in `return` works too.",
      "- `await tools.<name>({ ...args })` resolves to the value its declaration says. A failure it declares with `@throws` rejects with an instance of that class, which carries the failure's `_tag` and fields: check `error instanceof tools.<Class>` or `error._tag`. Any other rejection is a defect.",
      "- Await every call whose result matters: calls still running when the program ends are cancelled. Run independent calls at once with `Promise.all`.",
      TOOLS_RULE,
    ].join("\n"),
  ].join("\n\n"),
  heading: "Tools scripts can call (`await tools.<name>(args)`):",
  program: (tools) => {
    const manifest = manifestOf(tools);
    return {
      declarations: renderDeclarations("async", tools),
      wrap: (code) => wrapAsync(bodyOf(code), manifest),
    };
  },
};

/** What the async form's program is the body of. */
const ASYNC_OPEN = `${FIRST_PROBE}const __alchemyMain = async (tools) => {`;

const wrapAsync = (
  { body, lines }: { readonly body: string; readonly lines: number },
  manifest: Manifest,
) => `${ASYNC_OPEN}${body}
};
${LATER_PROBE}
${PRELUDE}
${origin(ASYNC_OPEN, lines)}
const __alchemyImport = (name) => {
  throw new Error("Programs cannot import " + JSON.stringify(name) + ": everything a program can use is in scope.");
};
try {
const __alchemyResult = await __alchemyMain(__alchemyTools(tools, ${JSON.stringify(manifest)},
  // A tool's failure is made here, so it takes the stack of the call the program made.
  (call, failure) => (...args) => {
    const site = new Error();
    return call(...args).catch((error) => { throw __alchemyAt(failure(error) ?? error, site); });
  },
  (tag, name) => {
    const declared = class extends Error {
      constructor(fields) {
        super(typeof fields.message === "string" ? fields.message : tag);
        Object.assign(this, fields);
        this._tag = tag;
        this.name = name;
      }
    };
    Object.defineProperty(declared, "name", { value: name });
    return declared;
  },
));
return typeof __alchemyResult === "function" ? await __alchemyResult() : __alchemyResult;
} catch (error) {
  throw __alchemyFailure(error, __alchemyWhere);
}`;

/** A program that runs its own Effect instead of exporting it. */
const RUNS_ITSELF = /\bEffect\s*\.\s*run(?:Promise|PromiseExit|Fork|Sync)\b/;

const effectConvention = (names: ReadonlyArray<string>, runtime: string): Convention => ({
  form: "effect",
  intro: [
    "Run an Effect program that calls other tools. The input is the program's source, with no code fence around it: an ES module whose default export is an Effect. The Effect is run, and what it succeeds with is the result. It runs in a sandbox: no Node, file system, network, or timers, so `Effect.sleep`, `Effect.timeout`, and timed schedules fail.",
    "```js\nexport default Effect.gen(function* () {\n  const result = yield* tools.<name>({ ...args });\n  return result;\n});\n```",
    [
      "- `tools.<name>({ ...args })` is an `Effect<A, E>` that requires nothing: `A` is the value its declaration says, `E` the failures it declares, each a `Data.TaggedError` class. Handle them with `Effect.catchTag`. Any other failure is a defect. Use `Effect.all(effects, { concurrency: 5 })` to call tools at once.",
      `- In scope: ${names.map((name) => `\`${name}\``).join(", ")} (effect's modules; \`Arr\`, \`Str\`, \`Num\` are effect/Array, effect/String, effect/Number). Importing them from \`effect\` works too; nothing else can be imported.`,
      "- The body of `Effect.gen(function* () { ... })` on its own, with `yield*` and `return`, works too.",
      TOOLS_RULE,
    ].join("\n"),
  ].join("\n\n"),
  heading: "Tools scripts can call (`yield* tools.<name>(args)`):",
  program: (tools) => {
    const manifest = manifestOf(tools);
    return {
      declarations: renderDeclarations("effect", tools),
      wrap: (code) => {
        const { body, module, lines } = bodyOf(code);
        // A module, or a body that runs its Effect itself, is an async
        // function; any other body is the generator of `Effect.gen`.
        const asynchronous = module || RUNS_ITSELF.test(body);
        const open = `${FIRST_PROBE}const __alchemyMain = ${
          asynchronous ? "async (tools) => {" : "(tools) => Effect.gen(function* () {"
        }`;
        return `${open}${body}
}${asynchronous ? "" : ")"};
${LATER_PROBE}
${PRELUDE}
${origin(open, lines)}
// The sandbox has no timers. Effect yields with a zero delay, which a
// microtask keeps deterministic; any real delay is a defect that says why.
const setTimeout = (callback, delay) => {
  if (delay > 0) throw new Error("Code mode scripts have no timers: Effect.sleep, Effect.timeout and timed schedules are unavailable.");
  const timer = { cancelled: false };
  Promise.resolve().then(() => { if (!timer.cancelled) callback(); });
  return timer;
};
const clearTimeout = (timer) => { if (timer) timer.cancelled = true; };
${runtime}
const { ${names.join(", ")} } = __alchemyEffect;
const __alchemyRoot = { ...__alchemyEffect, Array: Arr, String: Str, Number: Num, Function: { pipe, flow, identity } };
const __alchemyImport = (name) => {
  if (name === "effect") return __alchemyRoot;
  const module = name.startsWith("effect/") ? __alchemyRoot[name.slice(7)] : undefined;
  if (module !== undefined) return module;
  throw new Error("Programs cannot import " + JSON.stringify(name) + ": only these effect modules exist here: ${names.join(", ")}.");
};
const __alchemyScope = __alchemyTools(tools, ${JSON.stringify(manifest)},
  // A tool's failure is made here, so it takes the stack of the call the program made.
  (call, failure) => (...args) => {
    const site = new Error();
    return Effect.flatMap(
      Effect.promise(() => call(...args).then((value) => ({ value }), (error) => ({ error }))),
      (result) => {
        if (!("error" in result)) return Effect.succeed(result.value);
        const failed = failure(result.error);
        return failed === undefined
          ? Effect.die(__alchemyAt(result.error, site))
          : Effect.fail(__alchemyAt(failed, site));
      },
    );
  },
  (tag, name) => {
    const declared = class extends Data.TaggedError(tag) {
      constructor(fields) {
        const { _tag, ...rest } = fields;
        super(rest);
      }
    };
    Object.defineProperty(declared, "name", { value: name });
    return declared;
  },
);
let __alchemyExit;
try {
  let __alchemyProgram = ${asynchronous ? "await " : ""}__alchemyMain(__alchemyScope);
  if (typeof __alchemyProgram === "function") __alchemyProgram = await __alchemyProgram();
  if (!Effect.isEffect(__alchemyProgram)) return __alchemyProgram;
  __alchemyExit = await Effect.runPromiseExit(__alchemyProgram);
} catch (error) {
  throw __alchemyFailure(error, __alchemyWhere);
}
if (Exit.isSuccess(__alchemyExit)) return __alchemyExit.value;
// What failed, as Effect words it, then where: Effect's own rendering reads
// a stack as V8 writes it, so the frames come from the failure itself.
const __alchemyPretty = Cause.pretty(__alchemyExit.cause);
if (__alchemyWhere === undefined) throw new Error(__alchemyPretty);
const __alchemyCause = Cause.squash(__alchemyExit.cause);
const __alchemyFailed = new Error([
  ...__alchemyPretty.split("\\n").filter((line) => !/^\\s+at /.test(line)),
  ...__alchemyTrace(__alchemyCause !== null && typeof __alchemyCause === "object" ? __alchemyCause.stack : "", __alchemyWhere),
].join("\\n"));
__alchemyFailed.stack = "";
throw __alchemyFailed;`;
      },
    };
  },
});

/**
 * Programs written with promises: a module that calls
 * `await tools.<name>(args)` and exports its result as the default. A
 * tool's declared failures are classes that extend `Error`, named in its
 * `@throws` tags.
 *
 * **Example:** Async programs in an isolate of their own
 * ```typescript
 * const CodeModeLive = AI.CodeModeAsync.pipe(Layer.provide(AICloudflare.EvalWorkerLoader()));
 * ```
 *
 * @layer
 * @provides AI.CodeModeConvention
 */
export const CodeModeAsync: Layer.Layer<CodeModeConvention, never, Eval> = Eval.pipe(
  Effect.service,
  Effect.map((evaluator) => ({
    kind: "shared" as const,
    convention: Effect.succeed(asyncConvention),
    evaluator,
  })),
  Layer.effect(CodeModeConvention),
);

/**
 * Programs written as Effects: a module whose default export is an
 * Effect, which is run. `tools.<name>(args)` is an `Effect<A, E>` that
 * requires nothing, whose `E` is the tool's declared failures as
 * `Data.TaggedError` classes. effect's modules are in scope (`Effect`,
 * `Data`, `Option`, `Arr`, `pipe`, …), and a program may import them from
 * `effect`.
 *
 * Effect runs inside the sandbox with the program, so this pairs with
 * every `AI.Eval`. Programs have no timers: `Effect.sleep` and timed
 * schedules fail.
 *
 * **Example:** Effect programs in an isolate of their own
 * ```typescript
 * const CodeModeLive = AI.CodeModeEffect.pipe(Layer.provide(AICloudflare.EvalWorkerLoader()));
 * ```
 *
 * @layer
 * @provides AI.CodeModeConvention
 */
export const CodeModeEffect: Layer.Layer<CodeModeConvention, never, Eval> = Eval.pipe(
  Effect.service,
  Effect.map((evaluator) => ({
    kind: "shared" as const,
    // The runtime is ~190KB of source: load it only where it is used.
    convention: load(() => import("./internal/codemode-effect.generated.ts")).pipe(
      Effect.map(({ EFFECT_NAMES, EFFECT_RUNTIME }) =>
        effectConvention(EFFECT_NAMES, EFFECT_RUNTIME),
      ),
    ),
    evaluator,
  })),
  Layer.effect(CodeModeConvention),
);

/**
 * Run programs in a QuickJS VM on a worker thread of this process. Needs
 * Node or Bun (a Fly Machine, an ECS task, a container). The VM is
 * deterministic, so on Pi a program resumes after a restart.
 *
 * ### Limiting execution time
 * **Example:** Give each run at most one second
 * ```typescript
 * const CodeModeLive = AI.CodeModeAsync.pipe(
 *   Layer.provide(AI.EvalQuickJS({ timeoutMs: 1000 })),
 * );
 * ```
 *
 * ### Bundling the application
 * Pi looks for its worker beside the module that creates the sandbox. If
 * that module is bundled into your app, resolve the worker separately.
 *
 * **Example:** Load the worker from the installed Pi package
 * ```typescript
 * const CodeModeLive = AI.CodeModeAsync.pipe(
 *   Layer.provide(AI.EvalQuickJS({
 *     workerUrl: new URL(import.meta.resolve("@earendil-works/pi-codemode/worker")),
 *   })),
 * );
 * ```
 *
 * @layer
 * @provides AI.Eval
 */
export const EvalQuickJS = (
  options: {
    /**
     * Maximum milliseconds per run, including each replay on Pi. A shorter
     * Pi deadline still wins. Omit to leave Pi's deadline unchanged.
     * @default 300000 for direct evaluation; no additional limit on Pi
     */
    readonly timeoutMs?: number;
    /** Maximum QuickJS heap size in bytes. Omit for no explicit heap limit. */
    readonly memoryLimitBytes?: number;
    /**
     * Entry point for the QuickJS worker thread. Use a file URL or, for a
     * compiled Bun executable, the relative path to the embedded worker.
     * @default Pi's own worker file
     */
    readonly workerUrl?: string | URL;
  } = {},
): Layer.Layer<Eval> =>
  load(async () => {
    const { CodemodeSandbox } = await import("@earendil-works/pi-codemode");
    const cap = options.timeoutMs;
    if (cap === undefined) return new CodemodeSandbox(options);
    return new (class extends CodemodeSandbox {
      override start(code: string, run: CodemodeRunOptions) {
        const timeoutMs = run.timeoutMs !== undefined && run.timeoutMs < cap ? run.timeoutMs : cap;
        return super.start(code, { ...run, timeoutMs });
      }
    })(options);
  }).pipe(quickJSEvaluator, Layer.succeed(Eval));

/** The sandbox, running each script wrapped by `wrap`. */
export const wrapScripts = (
  sandbox: CodemodeSandboxBase,
  wrap: (code: string) => string,
): CodemodeSandboxBase =>
  new Proxy(sandbox, {
    get: (target, property) => {
      if (property === "start") {
        return (code: string, options: Parameters<CodemodeSandboxBase["start"]>[1]) =>
          target.start(wrap(code), options);
      }
      if (property === "execute") {
        return (code: string, options: Parameters<CodemodeSandboxBase["execute"]>[1]) =>
          target.execute(wrap(code), options);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
