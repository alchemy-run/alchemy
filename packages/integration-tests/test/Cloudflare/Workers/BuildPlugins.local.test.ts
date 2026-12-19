import { pathToFileURL } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import pathe from "pathe";
import BuildPluginAppWorker from "./fixtures/build-plugin/app/worker.ts";
import BuildPluginEffectWorker from "./fixtures/build-plugin/effect-worker.ts";
import { buildInfo, builds, graphql, swap } from "./fixtures/build-plugin/plugins.ts";

// Dev-mode tests run local providers behind the RPC sidecar, the topology
// `alchemy dev` uses: functions in props never cross it as data (#3362).
const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const fixture = (name: string) => pathe.resolve(import.meta.dirname, "fixtures/build-plugin", name);

class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: string }> {
  override get message() {
    return `${this.status}: ${JSON.stringify(this.body)}`;
  }
}

/** The Worker's body once it answers 200 with `expected`. */
const expectBody = (url: string, expected: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(url).pipe(
      Effect.flatMap((res) =>
        res.text.pipe(
          Effect.flatMap((body) =>
            res.status === 200 && body === expected
              ? Effect.succeed(body)
              : Effect.fail(new Unexpected({ status: res.status, body: body.slice(0, 300) })),
          ),
        ),
      ),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30 }),
    );
  });

/** A plugin answering `virtual:answer`, with RegExp hook filters. */
const answerPlugin = (answer: string) => ({
  name: "answer",
  resolveId: {
    filter: { id: /^virtual:answer$/ },
    handler: (id: string) => `\0${id}`,
  },
  load: {
    filter: { id: /^\0virtual:answer$/ },
    handler: () => `export default ${JSON.stringify(answer)};`,
  },
});

/** The files of `worker`'s prebuilt bundle on disk, if any. */
const prebuiltFiles = (worker: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(yield* dotAlchemyDirectory, "local", "prebuilt");
    if (!(yield* fs.exists(root))) return [];
    const files = yield* fs.readDirectory(root, { recursive: true });
    return files.filter((file) => file.split(/[\\/]/).includes(worker));
  });

const actionOf = (plan: any, id: string) =>
  (Object.values(plan.resources) as any[]).find((node: any) => node.resource.LogicalId === id)
    ?.action;

const tags = ["provider:cloudflare", "provider:cloudflare:worker", "local"];

test.provider(
  "build plugins with function hooks and RegExp filters run in dev",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (answer: string) =>
        Cloudflare.Worker("PluginWorker", {
          main: pathe.resolve(import.meta.dirname, "fixtures/build-plugin/worker.mjs"),
          build: { input: { plugins: [answerPlugin(answer)] } },
        });

      const v1 = yield* stack.deploy(program("42"));
      expect(v1.url).toMatch(/^http:\/\/localhost:\d+$/);
      expect(yield* expectBody(v1.url!, "42")).toBe("42");

      // The same plugin code plans as a noop; a changed output updates.
      expect(actionOf(yield* stack.plan(program("42")), "PluginWorker")).toBe("noop");
      const v2 = yield* stack.deploy(program("43"));
      expect(yield* expectBody(v2.url!, "43")).toBe("43");

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a destroyed Worker re-created with the same plugin object serves again",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // One plugin object across both deploys: the delete removed the
      // bundle, so the watcher it keyed must not be reused as-is.
      const program = Cloudflare.Worker("RecreatedPluginWorker", {
        main: fixture("worker.mjs"),
        build: { input: { plugins: [answerPlugin("again")] } },
      });
      const v1 = yield* stack.deploy(program);
      expect(yield* expectBody(v1.url!, "again")).toBe("again");
      yield* stack.destroy();
      const v2 = yield* stack.deploy(program);
      expect(yield* expectBody(v2.url!, "again")).toBe("again");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "an edit to a plugin-built Worker's source reaches the running Worker until it is deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-build-plugin-" });
      const main = path.join(dir, "worker.mjs");
      const message = path.join(dir, "message.mjs");
      yield* fs.writeFileString(
        main,
        `import answer from "virtual:answer";\nexport default { fetch: async () => new Response(answer + ":" + (await import("./message.mjs")).message) };\n`,
      );
      yield* fs.writeFileString(message, `export const message = "v1";\n`);

      const worker = yield* stack.deploy(
        Cloudflare.Worker("HotPluginWorker", {
          main,
          // A content-hashed entry name changes on every rebuild; the
          // served entry must not move with it. The edited module is a
          // nested chunk, so only a file below the entry's directory changes.
          build: {
            input: { plugins: [answerPlugin("hot")] },
            output: { entryFileNames: "[name]-[hash].js", chunkFileNames: "chunks/[name].js" },
          },
        }),
      );
      expect(yield* expectBody(worker.url!, "hot:v1")).toBe("hot:v1");

      // No redeploy: the watcher rebuilds with the plugin and the provider
      // serves the new output.
      yield* fs.writeFileString(message, `export const message = "v2";\n`);
      expect(yield* expectBody(worker.url!, "hot:v2")).toBe("hot:v2");
      expect(yield* prebuiltFiles("HotPluginWorker")).not.toEqual([]);

      // The delete removes the bundle and stops its watcher: a later edit
      // must not write it back.
      yield* stack.destroy();
      expect(yield* prebuiltFiles("HotPluginWorker")).toEqual([]);
      yield* fs.writeFileString(message, `export const message = "v3";\n`);
      yield* Effect.sleep("1500 millis");
      expect(yield* prebuiltFiles("HotPluginWorker")).toEqual([]);
    }).pipe(Effect.scoped, logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "an Effect-native Worker's build plugin runs in dev",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const worker = yield* stack.deploy(BuildPluginEffectWorker);
      expect(yield* expectBody(worker.url!, "effect:42")).toBe("effect:42");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "an app Worker with bindings, a Durable Object and package-style plugins runs in dev",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const worker = yield* stack.deploy(BuildPluginAppWorker);
      const client = yield* HttpClient.HttpClient;
      const get = client.get(worker.url!).pipe(
        Effect.flatMap((res) =>
          res.status === 200
            ? (res.json as Effect.Effect<Record<string, unknown>, never>)
            : Effect.fail(new Unexpected({ status: res.status, body: "" })),
        ),
        Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30 }),
      );
      const first = yield* get;
      expect(first).toMatchObject({ platform: "worker", build: "app-build", kv: true });
      expect(String(first.query).replace(/\s+/g, " ")).toBe("query Visits { visits }");
      // State lives in the Durable Object, not the bundle.
      expect((yield* get).hits).toBe(Number(first.hits) + 1);
      // The class's plugins are the same objects on every plan, and its
      // exports' functions are made anew: replans keep the running watcher.
      const started = builds.started;
      expect(actionOf(yield* stack.plan(BuildPluginAppWorker), "BuildPluginAppWorker")).toBe(
        "noop",
      );
      yield* stack.plan(BuildPluginAppWorker);
      expect(builds.started).toBe(started);
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "edits to plugin-loaded and plugin-swapped files reach the running Worker",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-build-plugin-" });
      const write = (name: string, content: string) =>
        fs.writeFileString(path.join(dir, name), content);
      yield* write(
        "worker.mjs",
        `import query from "./query.graphql";\nimport notes from "./notes.md?raw";\nimport { platform } from "./platform.mjs";\nexport default { fetch: () => new Response(platform() + ":" + query + ":" + notes) };\n`,
      );
      yield* write("platform.mjs", `export const platform = () => "node";\n`);
      yield* write("platform.worker.mjs", `export const platform = () => "worker-v1";\n`);
      yield* write("query.graphql", "{ one }\n");
      yield* write("notes.md", "n1");

      // A fresh set of plugin objects per plan, as a reloaded stack file makes.
      const program = () =>
        Cloudflare.Worker("EditedPluginWorker", {
          main: path.join(dir, "worker.mjs"),
          build: { input: { plugins: [swap("platform.mjs", "platform.worker.mjs"), graphql()] } },
        });
      const worker = yield* stack.deploy(program());
      expect(yield* expectBody(worker.url!, "worker-v1:{ one }:n1")).toBe("worker-v1:{ one }:n1");

      // A file only the plugin's `load` reads.
      yield* write("query.graphql", "{ two }\n");
      expect(yield* expectBody(worker.url!, "worker-v1:{ two }:n1")).toBe("worker-v1:{ two }:n1");
      // The file the plugin swaps in, which nothing imports by name.
      yield* write("platform.worker.mjs", `export const platform = () => "worker-v2";\n`);
      expect(yield* expectBody(worker.url!, "worker-v2:{ two }:n1")).toBe("worker-v2:{ two }:n1");

      // A file loaded through a `?raw` query, which its module id carries.
      yield* write("notes.md", "n2");
      expect(yield* expectBody(worker.url!, "worker-v2:{ two }:n2")).toBe("worker-v2:{ two }:n2");

      // New but equivalent plugin objects restart the watcher, and plan as
      // a noop that keeps serving the latest files.
      expect(actionOf(yield* stack.plan(program()), "EditedPluginWorker")).toBe("noop");
      const again = yield* stack.deploy(program());
      expect(yield* expectBody(again.url!, "worker-v2:{ two }:n2")).toBe("worker-v2:{ two }:n2");
      yield* write("query.graphql", "{ three }\n");
      expect(yield* expectBody(again.url!, "worker-v2:{ three }:n2")).toBe(
        "worker-v2:{ three }:n2",
      );
      yield* stack.destroy();
    }).pipe(Effect.scoped, logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "Workers sharing one plugin array each bundle with it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // One array for the whole app, as a shared config module exports it.
      const plugins = [answerPlugin("shared"), buildInfo("unused")];
      const { a, b } = yield* stack.deploy(
        Effect.gen(function* () {
          const a = yield* Cloudflare.Worker("SharedPluginWorkerA", {
            main: fixture("worker.mjs"),
            build: { input: { plugins } },
          });
          const b = yield* Cloudflare.Worker("SharedPluginWorkerB", {
            main: fixture("split-worker.mjs"),
            build: { input: { plugins } },
          });
          return { a, b };
        }),
      );
      expect(yield* expectBody(a.url!, "shared")).toBe("shared");
      expect(yield* expectBody(b.url!, "shared:chunk")).toBe("shared:chunk");
      // Deleting one stops only its own watcher.
      yield* stack.deploy(
        Cloudflare.Worker("SharedPluginWorkerB", {
          main: fixture("split-worker.mjs"),
          build: { input: { plugins } },
        }),
      );
      expect(yield* prebuiltFiles("SharedPluginWorkerA")).toEqual([]);
      expect(yield* expectBody(b.url!, "shared:chunk")).toBe("shared:chunk");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a plugin-built Worker keeps typed module rules and split chunks",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { rules, split } = yield* stack.deploy(
        Effect.gen(function* () {
          const rules = yield* Cloudflare.Worker("PluginRulesWorker", {
            main: fixture("rules-worker.mjs"),
            rules: [{ type: "Text", globs: ["**/*.md"] }],
            build: { input: { plugins: [answerPlugin("rules")] } },
          });
          const split = yield* Cloudflare.Worker("PluginSplitWorker", {
            main: fixture("split-worker.mjs"),
            build: { input: { plugins: [answerPlugin("split")] } },
          });
          return { rules, split };
        }),
      );
      const body = JSON.stringify({
        answer: "rules",
        readme: "module-rules-readme\n",
        data: "[object ArrayBuffer]",
      });
      expect(yield* expectBody(rules.url!, body)).toBe(body);
      expect(yield* expectBody(split.url!, "split:chunk")).toBe("split:chunk");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a plugin-built Worker keeps bundling defaults and nested output names",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // An old date gets `nodejs_compat` only as a bundling default, and the
      // nested entry would leave its chunks outside the entry's directory.
      const worker = yield* stack.deploy(
        Cloudflare.Worker("PluginNodeWorker", {
          main: fixture("node-worker.mjs"),
          compatibility: { date: "2025-01-01", flags: [] },
          build: {
            input: { plugins: [answerPlugin("node")] },
            output: {
              entryFileNames: "entry/[name].js",
              chunkFileNames: "chunks/[name]-[hash].js",
            },
          },
        }),
      );
      expect(yield* expectBody(worker.url!, "node:chunk")).toBe("node:chunk");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "dropping a Worker's plugins stops its prebuild watcher",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-build-plugin-" });
      const main = path.join(dir, "worker.mjs");
      const source = (version: string) =>
        `export default { fetch: () => new Response(${JSON.stringify(version)}) };\n`;
      yield* fs.writeFileString(main, source("v1"));
      const program = (plugins: boolean) =>
        Cloudflare.Worker("DroppedPluginWorker", {
          main,
          build: plugins ? { input: { plugins: [buildInfo("unused")] } } : undefined,
        });

      const v1 = yield* stack.deploy(program(true));
      expect(yield* expectBody(v1.url!, "v1")).toBe("v1");
      // The same Worker without plugins goes back to the provider's own
      // bundler, which picks up the next edit.
      const v2 = yield* stack.deploy(program(false));
      yield* fs.writeFileString(main, source("v2"));
      expect(yield* expectBody(v2.url!, "v2")).toBe("v2");

      // The prebuild watcher stopped, so its output never saw the edit.
      yield* Effect.sleep("1500 millis");
      const root = path.join(yield* dotAlchemyDirectory, "local", "prebuilt");
      const files = yield* prebuiltFiles("DroppedPluginWorker");
      expect(files.some((file) => file.endsWith("worker.js"))).toBe(true);
      for (const file of files) {
        if (!file.endsWith("worker.js")) continue;
        expect(yield* fs.readFileString(path.join(root, file))).not.toContain("v2");
      }
      yield* stack.destroy();
    }).pipe(Effect.scoped, logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a broken rebuild keeps serving the last good bundle",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (
        plugin: ReturnType<typeof answerPlugin> | { name: string; load: (id: string) => undefined },
      ) =>
        Cloudflare.Worker("RecoveringPluginWorker", {
          main: fixture("worker.mjs"),
          build: { input: { plugins: [plugin] } },
        });
      const v1 = yield* stack.deploy(program(answerPlugin("good")));
      expect(yield* expectBody(v1.url!, "good")).toBe("good");

      // New plugin objects start a new watcher (as a dev reload does); its
      // first build fails, and the Worker keeps the earlier bundle.
      const v2 = yield* stack.deploy(
        program({
          name: "broken",
          load: (id: string) => {
            if (id.endsWith("worker.mjs")) throw new Error("plugin exploded");
            return undefined;
          },
        }),
      );
      expect(yield* expectBody(v2.url!, "good")).toBe("good");

      // The next good plugin replaces it.
      const v3 = yield* stack.deploy(program(answerPlugin("fixed")));
      expect(yield* expectBody(v3.url!, "fixed")).toBe("fixed");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "overlapping plans with different plugins both complete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (answer: string, delay: number) =>
        Cloudflare.Worker("OverlapPluginWorker", {
          main: fixture("worker.mjs"),
          build: {
            input: {
              plugins: [
                {
                  ...answerPlugin(answer),
                  buildStart: () => new Promise<void>((resolve) => setTimeout(resolve, delay)),
                },
              ],
            },
          },
        });
      // Deployed first, so both plans diff (and prepare) the Worker.
      yield* stack.deploy(program("base", 0));
      // The second plan replaces the first plan's watcher before its first
      // build finishes; the first plan must still finish.
      const [first, second] = yield* Effect.all(
        [stack.plan(program("slow", 2_000)), stack.plan(program("fast", 0))],
        { concurrency: 2 },
      ).pipe(Effect.timeout("60 seconds"));
      // Both point the provider at the same directory (accepted limit:
      // plugin output changes plan as noop and reach the Worker via files).
      expect(actionOf(first, "OverlapPluginWorker")).toBe("noop");
      expect(actionOf(second, "OverlapPluginWorker")).toBe("noop");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a Worker whose first build fails serves the error and recovers on a fix",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-build-plugin-" });
      // A name that a `file://` URL encodes, so the placeholder entry and
      // the recovered build must agree on the entry's name regardless.
      const main = path.join(dir, "my worker.mjs");
      // Broken from the start, so no earlier bundle exists to fall back to.
      yield* fs.writeFileString(main, `import answer from "virtual:answer";\nexport default {{{\n`);

      const worker = yield* stack.deploy(
        Cloudflare.Worker("FailingPluginWorker", {
          main: pathToFileURL(main).href,
          // The recovered build adds a module typed by this rule, which the
          // error placeholder's rules must not drop.
          rules: [{ type: "Text", globs: ["**/*.md"] }],
          // `output.file` must not move the served entry away from the
          // placeholder the failed build wrote.
          build: {
            input: { plugins: [answerPlugin("recovered")] },
            output: { file: path.join(dir, "custom.js") },
          },
        }),
      );
      // The deploy succeeds and the Worker answers with the bundle error,
      // as the provider does for a Worker it bundles itself.
      const client = yield* HttpClient.HttpClient;
      const failure = yield* client.get(worker.url!).pipe(
        Effect.flatMap((res) =>
          res.text.pipe(
            Effect.flatMap((body) =>
              res.status === 500 && body.includes("Worker bundle failed")
                ? Effect.succeed(body)
                : Effect.fail(new Unexpected({ status: res.status, body: body.slice(0, 300) })),
            ),
          ),
        ),
        Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30 }),
      );
      expect(failure).toContain("Worker bundle failed");

      // Fixing the source, with no replan, reaches the Worker.
      yield* fs.writeFileString(path.join(dir, "notes.md"), "notes");
      yield* fs.writeFileString(
        main,
        `import answer from "virtual:answer";\nimport notes from "./notes.md";\nexport default { fetch: () => new Response(answer + ":" + typeof notes + ":" + notes) };\n`,
      );
      expect(yield* expectBody(worker.url!, "recovered:string:notes")).toBe(
        "recovered:string:notes",
      );
      yield* stack.destroy();
    }).pipe(Effect.scoped, logLevel),
  { tags, timeout: 120_000 },
);
