import { messageOf } from "alchemy/Util/error";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as AI from "./CodingTools.ts";
import { type ExecResult, Sandbox, Sandboxes, type SandboxError } from "./Sandbox.ts";

/**
 * A tool whose calls run in the session's sandbox. Its handler asks for the
 * sandbox when it is called, so the place sandboxes come from is looked up
 * here, while the tool is built: a plan then lists it as what the tool reaches.
 */
const inSandbox = <Input, Output>(
  handler: (input: Input) => Effect.Effect<Output, SandboxError | string, Sandbox>,
) =>
  Sandboxes.pipe(
    Effect.serviceOption,
    Effect.as((input: Input) => handler(input).pipe(Effect.mapError(messageOf))),
  );

/** The most of a command's output or a file the model is given. */
const MAX_CHARS = 30_000;

/** The end of `text`, which is where a command says what went wrong. */
const tail = (text: string) =>
  text.length <= MAX_CHARS
    ? text
    : `[${text.length - MAX_CHARS} characters cut]\n${text.slice(-MAX_CHARS)}`;

/**
 * `AI.Bash`: a shell command in the session's sandbox.
 */
export const Bash = AI.Bash.make(
  {
    description:
      "Run a shell command in the sandbox and return what it printed. The working directory does not carry from one call to the next: use absolute paths, or cd inside the command.",
    parameters: Schema.Struct({
      command: Schema.String.annotate({ description: "The shell command to run" }),
      timeout: Schema.optional(
        Schema.Number.check(Schema.isGreaterThan(0)).annotate({
          description: "Seconds to wait before giving up (default 120)",
        }),
      ),
    }),
    failure: Schema.String,
    success: Schema.Struct({
      exitCode: Schema.Number,
      stdout: Schema.String,
      stderr: Schema.String,
      /** The sandbox cut the output off before its end. */
      truncated: Schema.optional(Schema.Boolean),
    }),
  },
  inSandbox(
    Effect.fn(function* ({ command, timeout }) {
      const sandbox = yield* Sandbox;
      const result = yield* sandbox.exec(["bash", "-lc", command], {
        timeout: (timeout ?? 120) * 1000,
      });
      return {
        exitCode: result.exitCode,
        stdout: tail(result.stdout),
        stderr: tail(result.stderr),
        ...(result.truncated ? { truncated: true } : {}),
      };
    }),
  ),
);

/** `AI.Read`: a text file from the sandbox, with line numbers. */
export const Read = AI.Read.make(
  {
    description:
      "Read a text file from the sandbox. Returns its lines numbered from 1. Use offset and limit for a long file.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({ description: "Path of the file" }),
      offset: Schema.optional(
        Schema.Natural.annotate({ description: "First line to return, from 1 (default 1)" }),
      ),
      limit: Schema.optional(
        Schema.Natural.annotate({ description: "How many lines to return (default 2000)" }),
      ),
    }),
    failure: Schema.String,
    success: Schema.Struct({
      content: Schema.String,
      /** Lines in the whole file. */
      lines: Schema.Number,
    }),
    replay: "safe",
  },
  inSandbox(
    Effect.fn(function* ({ path, offset, limit }) {
      const sandbox = yield* Sandbox;
      const text = yield* sandbox.readTextFile(path);
      // The newline that ends a file starts no line. A `\r` stays: `edit` has to match it.
      const all = text === "" ? [] : text.replace(/\n$/, "").split("\n");
      const first = Math.max(1, offset ?? 1);
      return {
        content: tail(
          all
            .slice(first - 1, first - 1 + (limit ?? 2000))
            .map((line, index) => `${first + index}\t${line}`)
            .join("\n"),
        ),
        lines: all.length,
      };
    }),
  ),
);

/** `AI.Write`: a whole file in the sandbox, with its directories. */
export const Write = AI.Write.make(
  {
    description:
      "Write a whole file in the sandbox, creating its directories and replacing what was there.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({ description: "Path of the file" }),
      content: Schema.String.annotate({ description: "The file's full content" }),
    }),
    failure: Schema.String,
    success: Schema.Struct({ bytes: Schema.Number }),
  },
  inSandbox(
    Effect.fn(function* ({ path, content }) {
      const sandbox = yield* Sandbox;
      const made = yield* sandbox.exec([
        "sh",
        "-c",
        'mkdir -p -- "$(dirname -- "$1")"',
        "mkdir",
        path,
      ]);
      if (made.exitCode !== 0) {
        return yield* Effect.fail(
          made.stderr.trim() || `could not create the directory of ${path}`,
        );
      }
      yield* sandbox.writeFile(path, content);
      return { bytes: new TextEncoder().encode(content).length };
    }),
  ),
);

/** `AI.Edit`: replace exact text in a file in the sandbox. */
export const Edit = AI.Edit.make(
  {
    description:
      "Replace exact text in a file in the sandbox. oldText must match the file exactly and only once: include enough surrounding lines to make it unique.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({ description: "Path of the file" }),
      oldText: Schema.String.annotate({ description: "The exact text to replace" }),
      newText: Schema.String.annotate({ description: "What to put in its place" }),
    }),
    failure: Schema.String,
    success: Schema.Struct({ bytes: Schema.Number }),
  },
  inSandbox(
    Effect.fn(function* ({ path, oldText, newText }) {
      const sandbox = yield* Sandbox;
      const bytes = yield* sandbox.readFile(path);
      // The whole file is written back, so nothing around the edit may be lost in decoding it.
      const before = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        catch: () => `${path} is not UTF-8 text`,
      });
      const index = before.indexOf(oldText);
      if (oldText.length === 0 || index === -1) {
        return yield* Effect.fail(`oldText was not found in ${path}`);
      }
      if (before.lastIndexOf(oldText) !== index) {
        return yield* Effect.fail(
          `oldText matches more than one place in ${path}: add surrounding lines so it matches one`,
        );
      }
      const after = `${before.slice(0, index)}${newText}${before.slice(index + oldText.length)}`;
      yield* sandbox.writeFile(path, after);
      return { bytes: new TextEncoder().encode(after).length };
    }),
  ),
);

/**
 * Shell that sets `p` to the path in `$1`, with a leading `~` as the home
 * directory: a path given as an argument is not expanded by a shell. A file
 * named `-` is given as `./-`, which `grep` and `cd` don't read as their own `-`.
 */
const HOME_PATH = 'p=$1; case $p in "~") p=$HOME ;; "~/"*) p=$HOME/${p#"~/"} ;; -) p=./- ;; esac';

const MAX_LINES = 200;

const lines = ({ stdout, truncated = false }: ExecResult) => {
  // Output the sandbox cut off can end inside a line, which is then no match to report.
  const whole = truncated ? stdout.slice(0, stdout.lastIndexOf("\n") + 1) : stdout;
  const all = whole.split("\n").filter((line) => line.length > 0);
  return {
    matches: all.slice(0, MAX_LINES),
    truncated: truncated || all.length > MAX_LINES,
  };
};

const Found = Schema.Struct({
  matches: Schema.Array(Schema.String),
  /** More matched than are listed. */
  truncated: Schema.Boolean,
});

/** `AI.Grep`: `grep -rnHE` in the sandbox. */
export const Grep = AI.Grep.make(
  {
    description: `Search file contents with a regular expression. Returns matching lines as path:line:text, at most ${MAX_LINES}. Narrow the search with path or include when there are more.`,
    parameters: Schema.Struct({
      pattern: Schema.String.annotate({ description: "Extended regular expression to search for" }),
      path: Schema.optional(
        Schema.String.annotate({ description: "File or directory to search (default: .)" }),
      ),
      include: Schema.optional(
        Schema.String.annotate({
          description: 'Only search files matching this glob, e.g. "*.ts"',
        }),
      ),
    }),
    failure: Schema.String,
    success: Found,
    replay: "safe",
  },
  inSandbox(
    Effect.fn(function* ({ pattern, path, include }) {
      const sandbox = yield* Sandbox;
      const result = yield* sandbox.exec([
        "bash",
        "-c",
        `${HOME_PATH}; shift; exec grep -rnHE --exclude-dir=.git --exclude-dir=node_modules "$@" "$p"`,
        "grep",
        path ?? ".",
        ...(include === undefined ? [] : [`--include=${include}`]),
        "--",
        pattern,
      ]);
      // grep exits 1 when nothing matches, and 2 when it could not search.
      if (result.exitCode > 1) {
        return yield* Effect.fail(result.stderr.trim() || "grep could not search");
      }
      return lines(result);
    }),
  ),
);

/** `AI.Glob`: a `bash` glob in the sandbox. */
export const Glob = AI.Glob.make(
  {
    description: `Find files by glob pattern, such as "src/**/*.ts". Returns matching paths, at most ${MAX_LINES}.`,
    parameters: Schema.Struct({
      pattern: Schema.String.annotate({ description: "Glob pattern; ** matches any depth" }),
      path: Schema.optional(
        Schema.String.annotate({ description: "Directory to search from (default: .)" }),
      ),
    }),
    failure: Schema.String,
    success: Found,
    replay: "safe",
  },
  inSandbox(
    Effect.fn(function* ({ pattern, path }) {
      const sandbox = yield* Sandbox;
      const result = yield* sandbox.exec([
        "bash",
        "-O",
        "globstar",
        "-O",
        "nullglob",
        "-c",
        // An empty IFS keeps a pattern with spaces whole while it still expands.
        // A pattern with nothing to expand stays as it is, so each path is checked.
        `${HOME_PATH}; cd -- "$p" && IFS= && for f in $2; do if [ -e "$f" ] || [ -L "$f" ]; then printf "%s\\n" "$f"; fi; done`,
        "glob",
        path ?? ".",
        pattern,
      ]);
      if (result.exitCode !== 0) {
        return yield* Effect.fail(result.stderr.trim() || "glob could not search");
      }
      return lines(result);
    }),
  ),
);

/**
 * A Layer for every tool in `AI.CodingTools`, backed by the session's sandbox.
 * The Layer requires `Sandboxes`.
 */
export const CodingTools = Layer.mergeAll(Bash, Read, Edit, Write, Grep, Glob);
