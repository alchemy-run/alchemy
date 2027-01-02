// Type-checks the declarations of each package in `PACKAGES` the way a
// consumer of the published package does: in a new project outside the
// workspace, with the package installed from the preview registry and
// `skipLibCheck: false`.
//
// Inside the workspace every package resolves, including the optional peers
// and dev dependencies a `.d.ts` may name, and the Workers globals are loaded,
// so a declaration that only type-checks here goes unnoticed. Installed, only
// the package's own dependencies are present.
//
// It checks the explicit code exports except the opt-in runtimes, which need a
// platform the user installs (`optIn`). The Cloudflare project also installs
// the optional drivers that the SQL declarations import (`drivers`).
//
// Usage: node scripts/test-types-consumer.ts [--tag pr:3260:f5eaae7]
//
// Without `--tag` it installs the tarballs `pkg pack` just wrote a manifest
// for (`.pkg/pkg-manifest.json`), and skips a package that pack left out.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

class ConsumerFailed extends Data.TaggedError("ConsumerFailed")<{ readonly message: string }> {}

const REGISTRY = "https://pkg.alchemy.run";
/** The compiler and Node types, at the versions the workspace has. */
const TOOLS = ["typescript", "@types/node"] as const;

interface Checked {
  readonly name: string;
  /** Entry points for a platform the user installs, e.g. `@effect/platform-node`. */
  readonly optIn: ReadonlyArray<string>;
  /** SQL drivers to install with it, at the versions `packages/sql` has. */
  readonly drivers: ReadonlyArray<string>;
}

const PACKAGES: ReadonlyArray<Checked> = [
  {
    name: "alchemy",
    optIn: ["./Runtime/ContainerNode", "./Runtime/ContainerBun"],
    drivers: [],
  },
  {
    name: "@alchemy.run/cloudflare",
    optIn: [],
    // `@alchemy.run/sql`'s declarations import its optional peers.
    drivers: ["@types/pg", "mysql2", "pg", "tedious"],
  },
];

const Manifest = Schema.Struct({
  registry: Schema.String,
  packages: Schema.Array(Schema.Struct({ name: Schema.String, sha256: Schema.String })),
});
const Versioned = Schema.Struct({ version: Schema.String });
const Exported = Schema.Struct({ exports: Schema.Record(Schema.String, Schema.Unknown) });

const run = Effect.fn(function* (command: string, args: ReadonlyArray<string>, cwd: string) {
  const spawner = yield* ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(command, args, { cwd, stdout: "inherit", stderr: "inherit" }),
  );
  if (code !== 0)
    return yield* new ConsumerFailed({ message: `${command} ${args.join(" ")} exited ${code}` });
});

/** Where to install a package from: a tag, or the tarball of the last pack. */
const source = Effect.fn(function* (root: string, name: string, tag: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (Option.isSome(tag)) return `${REGISTRY}/${name}/${tag.value}`;
  const file = path.join(root, ".pkg", "pkg-manifest.json");
  if (!(yield* fs.exists(file))) return undefined;
  const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(Manifest))(
    yield* fs.readFileString(file),
  );
  const packed = manifest.packages.find((entry) => entry.name === name);
  return packed ? `${manifest.registry}/${name}/-/${packed.sha256}.tgz` : undefined;
});

/** Installs one package in a project of its own and type-checks every entry point. */
const check = Effect.fn(function* (root: string, checked: Checked, tarball: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { name, optIn, drivers } = checked;

  const versionAt = Effect.fn(function* (directory: string) {
    const manifest = yield* fs.readFileString(path.join(directory, "package.json"));
    return (yield* Schema.decodeEffect(Schema.fromJsonString(Versioned))(manifest)).version;
  });
  const devDependencies: Record<string, string> = {};
  for (const tool of TOOLS)
    devDependencies[tool] = yield* versionAt(path.join(root, "node_modules", tool));
  for (const driver of drivers)
    devDependencies[driver] = yield* versionAt(
      path.join(root, "packages", "sql", "node_modules", driver),
    );

  // A temporary directory is outside the workspace: nothing above it has a
  // `node_modules`, so only what is installed here resolves.
  const project = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-types-consumer-" });
  yield* fs.writeFileString(
    path.join(project, "package.json"),
    `${JSON.stringify(
      {
        name: "types-consumer",
        private: true,
        type: "module",
        dependencies: { [name]: tarball },
        devDependencies,
      },
      null,
      2,
    )}\n`,
  );
  yield* Console.log(`Installing ${tarball} in ${project}`);
  yield* run("npm", ["install", "--no-audit", "--no-fund"], project);

  // The installed manifest carries the published export map.
  const { exports } = yield* Schema.decodeEffect(Schema.fromJsonString(Exported))(
    yield* fs.readFileString(path.join(project, "node_modules", name, "package.json")),
  );
  const entries = Object.keys(exports).filter(
    (subpath) =>
      !subpath.includes("*") &&
      !subpath.startsWith("./bin/") &&
      subpath !== "./package.json" &&
      !optIn.includes(subpath),
  );
  yield* fs.writeFileString(
    path.join(project, "index.ts"),
    entries
      .map((subpath, i) => {
        const specifier = subpath === "." ? name : `${name}/${subpath.slice(2)}`;
        return `import type * as M${i} from "${specifier}";\nexport type T${i} = typeof M${i};\n`;
      })
      .join(""),
  );
  yield* Console.log(`Type-checking ${entries.length} entry points with skipLibCheck: false`);
  yield* run(
    "npx",
    [
      "tsc",
      "--noEmit",
      "--module",
      "preserve",
      "--moduleResolution",
      "bundler",
      "--target",
      "es2022",
      "--types",
      "node",
      "--skipLibCheck",
      "false",
      "--pretty",
      "false",
      "index.ts",
    ],
    project,
  );
}, Effect.scoped);

const command = Command.make(
  "test-types-consumer",
  {
    tag: Flag.String("tag").pipe(
      Flag.withDescription("A registry tag to install, such as pr:3260:f5eaae7 or branch:main"),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ tag }) {
    const path = yield* Path.Path;
    const root = path.resolve(import.meta.dirname, "..");
    for (const checked of PACKAGES) {
      const tarball = yield* source(root, checked.name, tag);
      if (tarball) yield* check(root, checked, tarball);
      else
        yield* Console.log(
          `No packed ${checked.name} to install: pass --tag, or run \`pkg pack\` first.`,
        );
    }
  }),
);

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
