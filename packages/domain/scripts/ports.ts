/**
 * Where each function of `effect` the engine runs came from, and whether it still does.
 *
 * The engine runs the library from `crates/symbolic/prelude/<Module>.ts`: effect's own
 * code, in the TypeScript the engine runs. This script holds each of those to the source
 * it was written from, so that a port cannot go stale unseen:
 *
 * - `source`: a print of the function as the installed `effect` writes it (and of the
 *   internal files its module is built on). `--check` fails where one changed: the library
 *   was upgraded, and that function has to be read again.
 * - `same`: whether the prelude writes it exactly as the library does. One that does not
 *   was changed by hand, for what the engine's TypeScript cannot say, and is the part that
 *   takes care: `ports` lists them.
 *
 * ```sh
 * pnpm --filter @alchemy.run/domain ports            # how many are the library's own code
 * pnpm --filter @alchemy.run/domain ports Option     # each function of one module
 * pnpm --filter @alchemy.run/domain ports --check    # fails where the library moved on
 * pnpm --filter @alchemy.run/domain ports --write    # writes down what it is written from now
 * ```
 */
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { binary } from "../src/Native.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const prelude = path.join(root, "crates/symbolic/prelude");
const require = createRequire(import.meta.url);
const effectHome = path.dirname(require.resolve("effect/package.json"));
const effectVersion = (
  JSON.parse(fs.readFileSync(path.join(effectHome, "package.json"), "utf8")) as { version: string }
).version;

const program = binary(process.env.SYMBOLIC_BINARY);
if (program === undefined || !fs.existsSync(program)) {
  console.error("the engine is not built: run `cargo build --release` in crates/");
  process.exit(2);
}
const table: ReadonlyArray<{ kind: string; name: string; runs: boolean }> = JSON.parse(
  execFileSync(program, ["--support"], { encoding: "utf8" }),
);

/** Code without its comments: what it says is the same however it is explained. */
const bare = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^import\b[^;]*?from\s+"[^"]+";?$/gm, "")
    .replace(/^export \{[^}]*\} from "[^"]+";?$/gm, "")
    .replace(/^export \* .*$/gm, "");

/** Many files printed one way, so that two that say the same read the same. */
const printed = (sources: Readonly<Record<string, string>>): Record<string, string> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ports-"));
  try {
    for (const [name, source] of Object.entries(sources)) {
      fs.writeFileSync(path.join(dir, `${name}.ts`), source);
    }
    execFileSync(
      path.join(root, "node_modules/.bin/oxfmt"),
      ["--disable-nested-config", "-c", path.join(root, "oxfmt.config.ts"), dir],
      { stdio: ["ignore", "ignore", "inherit"], cwd: root },
    );
    return Object.fromEntries(
      Object.keys(sources).map((name) => [
        name,
        fs.readFileSync(path.join(dir, `${name}.ts`), "utf8"),
      ]),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/** Each thing a printed file declares at its top, by the name the module gives it. */
const declared = (source: string): Map<string, string> => {
  const out = new Map<string, string>();
  const renamed = new Map<string, string>();
  for (const [, local, name] of source.matchAll(/(\w+) as (\w+)/g)) renamed.set(local!, name!);
  const lines = source.split("\n");
  let name: string | undefined;
  let body: Array<string> = [];
  const close = () => {
    if (name !== undefined) out.set(name, body.join("\n").trim());
  };
  for (const line of lines) {
    const start = /^(?:export )?(?:const|function|let|class) ([\w$]+)/.exec(line);
    if (start !== null) {
      close();
      const local = start[1]!;
      // A word of the language is written with a `_` after or before it.
      name = renamed.get(local) ?? local.replace(/^_|_$/, "");
      body = [line.replace(/^export /, "").replace(local, name)];
    } else if (line.startsWith("export {")) {
      close();
      name = undefined;
    } else if (name !== undefined) {
      body.push(line);
    }
  }
  close();
  return out;
};

const print = (text: string): string =>
  crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

interface Port {
  /** A print of the function as the library writes it. */
  readonly source: string;
  /** Whether the prelude writes it as the library does: `native` where the engine answers it itself. */
  readonly same: boolean | "native";
}

interface Ports {
  readonly effect: string;
  readonly internals: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, Readonly<Record<string, Port>>>>;
}

const ports = (): Ports => {
  const modules = [
    ...new Set(
      table
        .filter((row) => row.kind === "library" && row.runs)
        .map((row) => row.name.split(".")[0]!),
    ),
  ].filter((module) => fs.existsSync(path.join(effectHome, "dist", `${module}.js`)));
  const theirs = printed(
    Object.fromEntries(
      modules.map((module) => [
        module,
        bare(fs.readFileSync(path.join(effectHome, "dist", `${module}.js`), "utf8")),
      ]),
    ),
  );
  const ours = printed(
    Object.fromEntries(
      modules
        .filter((module) => fs.existsSync(path.join(prelude, `${module}.ts`)))
        .map((module) => [
          module,
          bare(fs.readFileSync(path.join(prelude, `${module}.ts`), "utf8")),
        ]),
    ),
  );
  // What a module is built on that is not its own: a change there is a change to it.
  const internals: Record<string, string> = {};
  for (const module of modules) {
    const source = fs.readFileSync(path.join(effectHome, "dist", `${module}.js`), "utf8");
    for (const [, file] of source.matchAll(/from "\.\/(internal\/[\w/]+\.js)"/g)) {
      internals[file!] ??= print(
        bare(fs.readFileSync(path.join(effectHome, "dist", file!), "utf8")),
      );
    }
  }
  const out: Record<string, Record<string, Port>> = {};
  for (const module of modules) {
    const library = declared(theirs[module]!);
    const written = declared(ours[module] ?? "");
    const names = table
      .filter((row) => row.kind === "library" && row.runs && row.name.startsWith(`${module}.`))
      .map((row) => row.name.slice(module.length + 1))
      .filter((name) => name !== "*")
      .sort((left, right) => left.localeCompare(right));
    out[module] = Object.fromEntries(
      names.map((name) => {
        const source = library.get(name) ?? "";
        const port = written.get(name);
        return [
          name,
          {
            source: print(source),
            same: port === undefined ? "native" : port === source,
          } satisfies Port,
        ];
      }),
    );
  }
  return {
    effect: effectVersion,
    internals: Object.fromEntries(
      Object.entries(internals).sort(([left], [right]) => left.localeCompare(right)),
    ),
    modules: out,
  };
};

const lockPath = path.join(here, "ports.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const named = args.filter((arg) => !arg.startsWith("--"));
const now = ports();

if (flags.has("--write")) {
  fs.writeFileSync(lockPath, `${JSON.stringify(now, null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), lockPath)}`);
} else if (flags.has("--check")) {
  const kept = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Ports;
  const moved: Array<string> = [];
  for (const [file, hash] of Object.entries(now.internals)) {
    if (kept.internals[file] !== hash) moved.push(`${file} (every module built on it)`);
  }
  for (const [module, functions] of Object.entries(now.modules)) {
    for (const [name, port] of Object.entries(functions)) {
      const was = kept.modules[module]?.[name];
      if (was === undefined) moved.push(`${module}.${name}: runs, and is not written down`);
      else if (was.source !== port.source)
        moved.push(`${module}.${name}: the library writes it otherwise now`);
      else if (was.same !== port.same)
        moved.push(`${module}.${name}: the prelude writes it otherwise now`);
    }
  }
  for (const [module, functions] of Object.entries(kept.modules)) {
    for (const name of Object.keys(functions)) {
      if (now.modules[module]?.[name] === undefined)
        moved.push(`${module}.${name}: no longer runs`);
    }
  }
  if (moved.length > 0) {
    console.error(
      `effect ${kept.effect} is what the prelude was written from, and ${now.effect} is installed.\n` +
        `Read each of these again, hold it to the tests, and run \`ports --write\`:\n  ${moved.join("\n  ")}`,
    );
    process.exit(1);
  }
} else {
  const rows = Object.entries(now.modules).map(([module, functions]) => {
    const all = Object.values(functions);
    return {
      module,
      same: all.filter((port) => port.same === true).length,
      edited: all.filter((port) => port.same === false).length,
      native: all.filter((port) => port.same === "native").length,
    };
  });
  const pad = (text: string | number, width: number) => String(text).padEnd(width);
  if (named.length > 0) {
    for (const module of named) {
      const functions = now.modules[module];
      if (functions === undefined) {
        console.error(`${module} is no module the engine runs any of`);
        process.exit(2);
      }
      for (const kind of [false, "native", true] as const) {
        const of = Object.entries(functions).filter(([, port]) => port.same === kind);
        const title =
          kind === true
            ? "the library's own code"
            : kind === false
              ? "changed by hand"
              : "answered by the engine";
        console.log(`\n${title} (${of.length})\n  ${of.map(([name]) => name).join("  ")}`);
      }
    }
  } else {
    console.log(`effect ${effectVersion}\n`);
    console.log(`${pad("module", 16)}${pad("as written", 12)}${pad("by hand", 9)}engine`);
    for (const row of rows) {
      console.log(`${pad(row.module, 16)}${pad(row.same, 12)}${pad(row.edited, 9)}${row.native}`);
    }
    const sum = (key: "same" | "edited" | "native") =>
      rows.reduce((total, row) => total + row[key], 0);
    console.log(
      `\n${sum("same")} are the library's own code, ${sum("edited")} were changed by hand, ${sum("native")} the engine answers itself`,
    );
  }
}
