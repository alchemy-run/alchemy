/**
 * Where each function of `effect` the engine runs came from, and whether it still does.
 *
 * The engine runs the library from what `crates/symbolic/build.rs` writes of two things:
 * effect's own code, taken from the `effect` that is installed, and
 * `crates/symbolic/ports/<Module>.ts`, where what had to be written otherwise is. This
 * script holds each function to the source it was written from, so that a port cannot go
 * stale unseen, and holds the ports to keeping none of the library's own code:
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
const portsHome = path.join(root, "crates/symbolic/ports");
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
/** Each module of the library as the engine runs it: the source it was built with. */
const prelude: Readonly<Record<string, string>> = JSON.parse(
  execFileSync(program, ["--prelude"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
);
/** The names a port leaves to `effect`: each stands where the library's own function goes. */
const left = (module: string): ReadonlySet<string> => {
  const file = path.join(portsHome, `${module}.ts`);
  if (!fs.existsSync(file)) return new Set();
  return new Set(
    [...fs.readFileSync(file, "utf8").matchAll(/^\/\/= (?:export )?([\w$]+)$/gm)].map(([, name]) =>
      name!.replace(/^_|_$/, ""),
    ),
  );
};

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
  /**
   * Whether the prelude writes it as the library does: `native` where the engine answers it
   * itself, `contract` where a contract of `crates/symbolic/contracts` says what it means.
   */
  readonly same: boolean | "native" | "contract";
}

interface Ports {
  readonly effect: string;
  readonly internals: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, Readonly<Record<string, Port>>>>;
}

/** The functions each module's contract writes. */
const contracted = (module: string): ReadonlySet<string> => {
  const file = path.join(here, "../../../crates/symbolic/contracts", `${module}.ts`);
  if (!fs.existsSync(file)) return new Set();
  return new Set(
    [...fs.readFileSync(file, "utf8").matchAll(/^export const (\w+)/gm)].map(([, name]) => name!),
  );
};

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
        .filter((module) => prelude[module] !== undefined)
        .map((module) => [module, bare(prelude[module]!)]),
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
    const contract = contracted(module);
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
            same: contract.has(name) ? "contract" : port === undefined ? "native" : port === source,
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
  // None of the library's own code is kept in this repository: a function a port writes
  // exactly as the library does is left to the library.
  const copied = Object.entries(now.modules).flatMap(([module, functions]) => {
    const taken = left(module);
    return Object.entries(functions)
      .filter(([name, port]) => port.same === true && !taken.has(name))
      .map(([name]) => `${module}.${name}`);
  });
  if (copied.length > 0) {
    console.error(
      `These are written in crates/symbolic/ports exactly as effect writes them. Put \`//= export name\` in the place of each, and the engine takes it from effect when it is built:\n  ${copied.join("\n  ")}`,
    );
    process.exit(1);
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
      contract: all.filter((port) => port.same === "contract").length,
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
      for (const kind of [false, "native", "contract", true] as const) {
        const of = Object.entries(functions).filter(([, port]) => port.same === kind);
        const title =
          kind === true
            ? "the library's own code"
            : kind === false
              ? "changed by hand"
              : kind === "contract"
                ? "written by a contract"
                : "answered by the engine";
        console.log(`\n${title} (${of.length})\n  ${of.map(([name]) => name).join("  ")}`);
      }
    }
  } else {
    console.log(`effect ${effectVersion}\n`);
    console.log(
      `${pad("module", 16)}${pad("as written", 12)}${pad("by hand", 9)}${pad("engine", 8)}contract`,
    );
    for (const row of rows) {
      console.log(
        `${pad(row.module, 16)}${pad(row.same, 12)}${pad(row.edited, 9)}${pad(row.native, 8)}${row.contract}`,
      );
    }
    const sum = (key: "same" | "edited" | "native" | "contract") =>
      rows.reduce((total, row) => total + row[key], 0);
    console.log(
      `\n${sum("same")} are the library's own code, ${sum("edited")} were changed by hand, ${sum("native")} the engine answers itself, ${sum("contract")} are written by a contract`,
    );
  }
}
