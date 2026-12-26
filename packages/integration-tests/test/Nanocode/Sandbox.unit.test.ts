import * as AI from "@alchemy.run/ai";
import { sandboxOf } from "@alchemy.run/ai/Sandbox";
import { CodingTools, HarnessLive, harness, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, type Response } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { workspaceForTool } from "../../../nanocode/src/internal/toolSandbox.ts";
import { workspaceHost } from "../../../nanocode/src/internal/workspace.ts";
import { Editor, EditorLive, model, scripted, Scripted, file } from "./fixtures/Editor.ts";
import { usage } from "./fixtures/Vision.ts";

const localSandboxes = (root: string) =>
  AI.LocalSandboxes().pipe(
    Layer.provide(Layer.merge(AI.DirectoryWorkspaces(root), BunServices.layer)),
  );

describe("Nanocode sandboxes", { tags: ["unit", "provider:nanocode"] }, () => {
  test.live(
    "a cell tool shares thread state with its session until deletion",
    () => {
      class Count extends AI.ThreadState("count", { schema: Schema.Number, initial: 0 }) {}
      const increment = AI.Tool(
        "increment",
        {
          description: "Increment the count.",
          parameters: Schema.Struct({}),
          success: Schema.Number,
        },
        () => Count.update((n) => n + 1),
      );
      const editor = Editor.toLayer({ description: "Count." })`Use ${AI.CodeMode(increment)}.`;
      const live = Layer.mergeAll(
        HarnessLive,
        AI.DefaultModel(Scripted),
        RuntimeContext.phantom,
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(scripted("text(await tools.increment({}))"), SqliteStorage(":memory:")),
        ),
      );
      return Effect.gen(function* () {
        const process = yield* Editor;
        const session = process.get("first");
        yield* session.state(Count).set(41);
        yield* session.prompt("Increment.");
        expect(yield* session.state(Count)).toBe(42);
        expect(yield* process.get("second").state(Count)).toBe(0);
        yield* process.delete("first");
        expect(yield* process.get("first").state(Count)).toBe(0);
      }).pipe(Effect.provide(editor.pipe(Layer.provideMerge(live))));
    },
    { timeout: 10000 },
  );
  test.live(
    "a program follows and starts processes beside the process's own tools",
    () => {
      class Steps extends (AI.Process<Steps>()("Steps", {
        description: "How to answer",
      })`Answer from the checklist.`) {}
      const Lookup = AI.Tool(
        "lookup",
        { description: "Look up.", parameters: Schema.Struct({}), success: Schema.String },
        () => Effect.succeed("ticket"),
      );
      const editor = Editor.toLayer({
        description: "Look up.",
      })`Use ${AI.CodeMode(Lookup)}. Follow ${Steps}, or start ${AI.Self}.`;
      const script = scripted(`
        const { instructions } = await tools.follow_editor({ process: "Steps" });
        const { session } = await tools.start_editor({ text: "Go on.", session: "child" });
        text([await tools.lookup({}), instructions, session].join("|"));
      `);
      return Effect.gen(function* () {
        const { text } = yield* (yield* Editor).get("parent").prompt("Look up.");
        expect(text).toContain("ticket|Answer from the checklist.|child");
      }).pipe(
        Effect.provide(
          editor.pipe(
            Layer.provideMerge(
              Layer.mergeAll(HarnessLive, AI.DefaultModel(Scripted), RuntimeContext.phantom).pipe(
                Layer.provideMerge(Layer.mergeAll(script, SqliteStorage(":memory:"))),
              ),
            ),
          ),
        ),
      );
    },
    { timeout: 10000 },
  );
  test.live(
    "an edit whose text matches more than one place leaves the file as it was",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const path = (yield* Path.Path).join(root, "letters.txt");
        yield* fs.writeFileString(path, "aaa b");
        const script = scripted(`
          const edit = (oldText) =>
            tools.edit({ path: ${JSON.stringify(path)}, oldText, newText: "X" })
              .then(() => "edited", (error) => String(error));
          for (const oldText of ["aa", "", "c", "b"]) text("[" + await edit(oldText) + "]");
        `);
        const { text } = yield* Effect.gen(function* () {
          return yield* (yield* Editor).get("letters").prompt("Edit.");
        }).pipe(
          Effect.provide(
            Editor.toLayer({ description: "Edit." })`Use ${AI.CodeMode(AI.Edit)}.`.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  HarnessLive,
                  CodingTools,
                  AI.DefaultModel(Scripted),
                  RuntimeContext.phantom,
                ),
              ),
              Layer.provideMerge(
                Layer.mergeAll(script, localSandboxes(root), SqliteStorage(":memory:")),
              ),
            ),
          ),
        );
        // `aa` starts at two places of `aaa`, which overlap.
        expect(text).toContain("matches more than one place");
        expect(text.match(/was not found/g)).toHaveLength(2);
        expect(text).toContain("[edited]");
        expect(yield* fs.readFileString(path)).toBe("aaa X");
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "the individual tools keep a file's other bytes, and take a path that starts with a hyphen",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const marked = path.join(root, "marked.txt");
        const binary = path.join(root, "binary");
        const bytes = new TextEncoder().encode("\uFEFFdraft\r\n");
        yield* fs.writeFile(marked, bytes);
        yield* fs.writeFile(binary, new Uint8Array([100, 0xff, 0xfe]));
        const script = scripted(`
          const said = (call) => call.then((value) => value, (error) => String(error));
          const edit = (path, oldText) => said(tools.edit({ path, oldText, newText: "ready" }));
          text("<" + JSON.stringify([
            await edit(${JSON.stringify(marked)}, "draft"),
            await edit(${JSON.stringify(binary)}, "d"),
            await said(tools.write({ path: "-data/report.txt", content: "kept" })),
            await said(tools.glob({ path: "-data", pattern: "*" })),
            await said(tools.write({ path: "-data/report.txt/below", content: "lost" })),
            await said(tools.write({ path: "-/notes.txt", content: "kept" })),
            await said(tools.glob({ path: "-", pattern: "*" })),
            await said(tools.grep({ path: "-", pattern: "kept" })),
            await said(tools.bash({ command: "true", timeout: 0 })),
          ]) + ">");
        `);
        const { text } = yield* Effect.gen(function* () {
          return yield* (yield* Editor).get("bytes").prompt("Edit.");
        }).pipe(
          Effect.provide(
            Editor.toLayer({
              description: "Edit.",
            })`Use ${AI.CodeMode(AI.Edit, AI.Write, AI.Grep, AI.Glob, AI.Bash)}.`.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  HarnessLive,
                  CodingTools,
                  AI.DefaultModel(Scripted),
                  RuntimeContext.phantom,
                ),
              ),
              Layer.provideMerge(
                Layer.mergeAll(script, localSandboxes(root), SqliteStorage(":memory:")),
              ),
            ),
          ),
        );
        expect(JSON.parse(text.slice(text.indexOf("<") + 1, text.lastIndexOf(">")))).toEqual([
          { bytes: bytes.length },
          expect.stringContaining("is not UTF-8 text"),
          { bytes: 4 },
          { matches: ["report.txt"], truncated: false },
          expect.stringContaining("mkdir"),
          { bytes: 4 },
          { matches: ["notes.txt"], truncated: false },
          { matches: ["./-/notes.txt:1:kept"], truncated: false },
          expect.stringContaining("greater than 0"),
        ]);
        // The session's own directory is the only other entry beside the two files.
        const [session] = (yield* fs.readDirectory(root)).filter(
          (name) => name !== "binary" && name !== "marked.txt",
        );
        expect(yield* fs.readFileString(path.join(root, session!, "-data/report.txt"))).toBe(
          "kept",
        );
        expect(yield* fs.readFile(marked)).toEqual(new TextEncoder().encode("\uFEFFready\r\n"));
        expect(yield* fs.readFile(binary)).toEqual(new Uint8Array([100, 0xff, 0xfe]));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "output the workspace cut off and a search it lost are reported, and its own file calls get no path like an option",
    () => {
      const written: string[] = [];
      const service = {
        run: async (_call: unknown, { command }: { command: string }) =>
          command.includes("lost")
            ? { stdout: "", stderr: "", exit_code: -1, truncated: false }
            : {
                stdout: "src/a.ts:1:one\nsrc/b.ts:2:two\nsrc/unfin",
                stderr: "",
                exit_code: 0,
                truncated: true,
              },
        write: async (_call: unknown, path: string) => {
          written.push(path);
        },
      };
      const env = {
        WORK: {
          getByName: () => ({ id: { toString: () => "object" }, alchemyWorkspace: async () => 1 }),
        },
        WORKSANDBOX: service,
      };
      const open = workspaceForTool(env, "WORK", {
        account_id: "account",
        session_name: "name",
        session_id: "session",
      } as never)!;
      const script = scripted(`
        text("<" + JSON.stringify([
          await tools.grep({ pattern: "o" }),
          await tools.glob({ pattern: "**" }),
          (await tools.bash({ command: "cat long" })).truncated,
          await tools.write({ path: "-data/report.txt", content: "kept" }),
          await tools.grep({ pattern: "lost" }).catch((error) => String(error)),
        ]) + ">");
      `);
      return Effect.gen(function* () {
        const { text } = yield* (yield* Editor).get("cut").prompt("Search.");
        const matches = ["src/a.ts:1:one", "src/b.ts:2:two"];
        expect(JSON.parse(text.slice(text.indexOf("<") + 1, text.lastIndexOf(">")))).toEqual([
          { matches, truncated: true },
          { matches, truncated: true },
          true,
          { bytes: 4 },
          expect.stringContaining("grep could not search"),
        ]);
        expect(written).toEqual(["./-data/report.txt"]);
      }).pipe(
        Effect.provide(
          Editor.toLayer({
            description: "Search.",
          })`Use ${AI.CodeMode(AI.Write, AI.Grep, AI.Glob, AI.Bash)}.`.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                HarnessLive,
                CodingTools,
                AI.DefaultModel(Scripted),
                RuntimeContext.phantom,
              ),
            ),
            Layer.provideMerge(
              Layer.mergeAll(
                script,
                Layer.succeed(AI.Sandboxes, {
                  open: () => open,
                  suspend: () => Effect.void,
                  remove: () => Effect.void,
                }),
                SqliteStorage(":memory:"),
              ),
            ),
          ),
        ),
      );
    },
    { timeout: 10000 },
  );
  test.live(
    "a sandbox that failed to open is opened again by the next tool call, and then kept",
    () => {
      let opens = 0;
      const script = scripted(`
        const said = (call) => call.then((value) => value.stdout, (error) => String(error));
        text("<" + JSON.stringify([
          await said(tools.bash({ command: "one" })),
          await said(tools.bash({ command: "two" })),
          await said(tools.bash({ command: "three" })),
        ]) + ">");
      `);
      const sandboxes = Layer.succeed(AI.Sandboxes, {
        open: () =>
          Effect.suspend(() =>
            ++opens === 1
              ? Effect.fail("the platform is busy")
              : Effect.succeed({
                  exec: (command) =>
                    Effect.succeed({ exitCode: 0, stdout: [command].flat().at(-1)! }),
                  start: () => Effect.die("unexpected"),
                } satisfies AI.SandboxHandle),
          ),
        suspend: () => Effect.void,
        remove: () => Effect.void,
      });
      return Effect.gen(function* () {
        const { text } = yield* (yield* Editor).get("busy").prompt("Run.");
        expect(JSON.parse(text.slice(text.indexOf("<") + 1, text.lastIndexOf(">")))).toEqual([
          expect.stringContaining("the platform is busy"),
          "two",
          "three",
        ]);
        expect(opens).toBe(2);
      }).pipe(
        Effect.provide(
          Editor.toLayer({ description: "Run." })`Use ${AI.CodeMode(AI.Bash)}.`.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                HarnessLive,
                CodingTools,
                AI.DefaultModel(Scripted),
                RuntimeContext.phantom,
              ),
            ),
            Layer.provideMerge(Layer.mergeAll(script, sandboxes, SqliteStorage(":memory:"))),
          ),
        ),
      );
    },
    { timeout: 10000 },
  );
  test.live(
    "nanocode's own edit keeps a file's other bytes, and a directory is not read as an empty file",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const marked = path.join(root, "marked.txt");
        const binary = path.join(root, "binary");
        yield* fs.writeFile(marked, new TextEncoder().encode("\uFEFFdraft\r\n"));
        yield* fs.writeFile(binary, new Uint8Array([100, 0xff, 0xfe]));
        const edit = (file_path: string, old_string: string) => ({
          name: "Edit",
          params: { file_path, old_string, new_string: "ready" },
        });
        const asked = (step: { name: string; params: object }) =>
          Effect.gen(function* () {
            return (yield* (yield* Editor).get("native").prompt("Go on.")).text;
          }).pipe(
            Effect.provide(
              EditorLive.pipe(
                Layer.provideMerge(
                  Layer.mergeAll(
                    HarnessLive,
                    CodingTools,
                    AI.DefaultModel(Scripted),
                    RuntimeContext.phantom,
                  ),
                ),
                Layer.provideMerge(
                  Layer.mergeAll(scripted([step]), localSandboxes(root), SqliteStorage(":memory:")),
                ),
              ),
            ),
          );
        yield* asked(edit(marked, "draft"));
        expect(yield* fs.readFile(marked)).toEqual(new TextEncoder().encode("\uFEFFready\r\n"));
        expect(yield* asked(edit(binary, "d"))).toContain("is not UTF-8 text");
        expect(yield* fs.readFile(binary)).toEqual(new Uint8Array([100, 0xff, 0xfe]));
        expect(yield* asked({ name: "Read", params: { file_path: root } })).toMatch(/directory/i);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.effect("a file or path the sandbox cut off is refused, not taken as whole", () =>
    Effect.gen(function* () {
      const commands: string[] = [];
      const cutOff = (stdout: string) =>
        sandboxOf({
          exec: (command) =>
            Effect.sync(() => {
              commands.push([command].flat().join(" "));
              return { exitCode: 0, stdout, truncated: true };
            }),
          start: () => Effect.die("unexpected"),
        });
      // The first half of a file's base64, which decodes on its own.
      const read = yield* cutOff("YWJj").readFile("letters").pipe(Effect.flip);
      expect(read.message).toContain("cut the file off");

      const root = yield* workspaceHost(cutOff("/workspace")).pipe(Effect.flip);
      expect(root.message).toContain("no absolute working directory");
      const { host } = yield* workspaceHost(cutOff("/tmp/nano"), "/workspace");
      commands.length = 0;
      const stdin = { command: "cat", cwd: "/workspace", timeout_ms: null, stdin: "text" };
      const refused = yield* Effect.tryPromise({
        try: () => host.run(stdin, new AbortController().signal),
        catch: String,
      }).pipe(Effect.flip);
      expect(refused).toContain("mktemp's output was cut off");
      expect(commands).toEqual(["mktemp /tmp/nanocode.XXXXXXXXXX"]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
  test.live(
    "read counts a file's own lines, and takes whole numbers for its range",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const path = yield* Path.Path;
        const files = {
          empty: "",
          ended: "one\n\ntwo\n",
          open: "one\ntwo",
          windows: "one\r\ntwo\r\n",
        };
        for (const [name, content] of Object.entries(files))
          yield* fs.writeFileString(path.join(root, name), content);
        const script = scripted(`
          const read = (name, range) =>
            tools.read({ path: ${JSON.stringify(root)} + "/" + name, ...range })
              .catch(() => "refused");
          text("<" + JSON.stringify([
            await read("empty"), await read("ended"), await read("open"), await read("windows"),
            await read("ended", { offset: 0, limit: 1 }), await read("ended", { offset: 3 }),
            await read("ended", { offset: 1.5 }), await read("ended", { limit: -1 }),
          ]) + ">");
        `);
        const { text } = yield* Effect.gen(function* () {
          return yield* (yield* Editor).get("lines").prompt("Read.");
        }).pipe(
          Effect.provide(
            Editor.toLayer({ description: "Read." })`Use ${AI.CodeMode(AI.Read)}.`.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  HarnessLive,
                  CodingTools,
                  AI.DefaultModel(Scripted),
                  RuntimeContext.phantom,
                ),
              ),
              Layer.provideMerge(
                Layer.mergeAll(script, localSandboxes(root), SqliteStorage(":memory:")),
              ),
            ),
          ),
        );
        expect(JSON.parse(text.slice(text.indexOf("<") + 1, text.lastIndexOf(">")))).toEqual([
          { content: "", lines: 0 },
          { content: "1\tone\n2\t\n3\ttwo", lines: 3 },
          { content: "1\tone\n2\ttwo", lines: 2 },
          { content: "1\tone\r\n2\ttwo\r", lines: 2 },
          { content: "1\tone", lines: 3 },
          { content: "3\ttwo", lines: 3 },
          "refused",
          "refused",
        ]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "a workspace whose directory ends in a space keeps its files there",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.join(yield* fs.makeTempDirectoryScoped(), "project ");
        yield* fs.makeDirectory(root);
        const workspaces = Layer.succeed(AI.Workspaces, {
          mount: Effect.succeed({
            lasting: true,
            open: () => Effect.succeed({ directory: root }),
          }),
        });
        const sandboxes = AI.LocalSandboxes().pipe(
          Layer.provide(Layer.merge(workspaces, BunServices.layer)),
        );
        yield* Effect.gen(function* () {
          yield* (yield* Editor).get("spaced").prompt("Set the status.");
        }).pipe(
          Effect.provide(
            EditorLive.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  HarnessLive,
                  CodingTools,
                  AI.DefaultModel(Scripted),
                  RuntimeContext.phantom,
                ),
              ),
              Layer.provideMerge(Layer.mergeAll(model, sandboxes, SqliteStorage(":memory:"))),
            ),
          ),
        );
        expect(yield* fs.readFileString(path.join(root, file))).toBe("ready");
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "native cells use structured tool results and the configured fetch policy",
    () =>
      Effect.gen(function* () {
        const Lookup = AI.Tool(
          "lookup",
          {
            description: "Look up a resource.",
            parameters: Schema.Struct({}),
            success: Schema.Struct({ id: Schema.String }),
          },
          () => Effect.succeed({ id: "ticket-123" }),
        );
        const lookup = Editor.toLayer({
          description: "Look up a resource.",
        })`Use ${AI.CodeMode(Lookup)}.`;
        const script = scripted(`
        const { id } = await tools.lookup({});
        try { text(await (await fetch("https://example.invalid/" + id)).text()) }
        catch (error) { text(String(error)) }
      `);
        const ask = (handler: typeof HarnessLive) =>
          Effect.gen(function* () {
            const session = (yield* Editor).get("reader");
            const reply = yield* session.prompt("Look up the ticket.");
            const results = (yield* session.history()).items
              .map(({ item }) => item)
              .filter((item) => item.type === "tool");
            expect(results).toMatchObject([
              { name: "lookup", isError: false, output: '{"id":"ticket-123"}' },
              { name: "fetch", isError: handler === HarnessLive },
              {
                name: "exec",
                isError: false,
                output: expect.stringContaining(reply.text.trim().split("\n").at(-1)!),
              },
            ]);
            return reply.text;
          }).pipe(
            Effect.provide(
              lookup.pipe(
                Layer.provideMerge(
                  Layer.mergeAll(handler, AI.DefaultModel(Scripted), RuntimeContext.phantom).pipe(
                    Layer.provideMerge(Layer.mergeAll(script, SqliteStorage(":memory:"))),
                  ),
                ),
              ),
            ),
          );
        expect(yield* ask(HarnessLive)).toContain("Cell fetch disabled");
        expect(
          yield* ask(harness({ fetch: async (url) => new globalThis.Response(url) })),
        ).toContain("https://example.invalid/ticket-123");
      }),
    { timeout: 10000 },
  );
  test.live(
    "cell writes, appends and stdin exceed the shell argument limit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const code = Editor.toLayer({
          description: "Write files.",
        })`Use ${AI.CodeMode(AI.CodingTools)}.`;
        const script = scripted(`
        await bash.writeFile("bits/data", new Uint8Array(102400).fill(212));
        await bash.appendFile("bits/data", new Uint8Array(102400).fill(0));
        text((await bash("set -o pipefail; [[ -n $BASH_VERSION ]] && wc -c", {stdin: "s".repeat(150000)})).stdout);
      `);
        const live = Layer.mergeAll(
          HarnessLive,
          CodingTools,
          AI.DefaultModel(Scripted),
          RuntimeContext.phantom,
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(script, localSandboxes(root), SqliteStorage(":memory:")),
          ),
        );
        const reply = yield* Effect.gen(function* () {
          return yield* (yield* Editor).get("writer").prompt("Write binary data.");
        }).pipe(Effect.provide(code.pipe(Layer.provideMerge(live))));
        expect(reply.text).toContain("150000");
        const [key] = yield* fs.readDirectory(root);
        const data = yield* fs.readFile(path.join(root, key!, "bits", "data"));
        expect(data).toEqual(new Uint8Array(204800).fill(212, 0, 102400));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 15000 },
  );
  test.live(
    "instructions name the coding tools a session is offered",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const asked = (
          process: Layer.Layer<
            Editor,
            never,
            AI.Harness | AI.DefaultModel | Layer.Success<typeof CodingTools>
          >,
        ) => {
          const seen: Array<{ system: string; tools: ReadonlyArray<string> }> = [];
          const model = Scripted.layer(
            Layer.effect(
              LanguageModel.LanguageModel,
              LanguageModel.make({
                generateText: () => Effect.die("Expected a streamed turn"),
                streamText: ({ prompt, tools }) => {
                  seen.push({ system: JSON.stringify(prompt), tools: tools.map((t) => t.name) });
                  return Stream.make<Array<Response.StreamPartEncoded>>({
                    type: "finish",
                    reason: "stop",
                    usage,
                  });
                },
              }),
            ),
          );
          const live = Layer.mergeAll(
            HarnessLive,
            CodingTools,
            AI.DefaultModel(Scripted),
            RuntimeContext.phantom,
          ).pipe(
            Layer.provideMerge(
              Layer.mergeAll(model, localSandboxes(root), SqliteStorage(":memory:")),
            ),
          );
          return Effect.gen(function* () {
            yield* (yield* Editor).get("named").prompt("Edit.");
            return seen[0]!;
          }).pipe(Effect.provide(process.pipe(Layer.provideMerge(live))));
        };
        const all = yield* asked(
          Editor.toLayer({
            description: "Edit.",
          })`Edit with ${AI.CodingTools}; find with ${AI.Grep}.`,
        );
        expect(all.system).toContain(
          "Edit with `Bash`, `Read`, `Edit`, `Write`; find with `Bash`.",
        );
        expect(all.tools).toEqual(expect.arrayContaining(["Bash", "Read", "Edit", "Write"]));
        const some = yield* asked(
          Editor.toLayer({ description: "Edit." })`Read with ${AI.Read}; find with ${AI.Grep}.`,
        );
        expect(some.system).toContain("Read with `read`; find with `grep`.");
        expect(some.tools).toEqual(expect.arrayContaining(["read", "grep"]));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 15000 },
  );
  for (const [provider, model, names] of [
    ["claude", "claude-sonnet-5-5", ["Bash", "Read", "Edit", "Write"]],
    ["codex", "gpt-6.2-sol", ["exec_command", "apply_patch"]],
    ["pi", "claude-sonnet-5-5", ["bash", "read", "edit", "write"]],
    ["antigravity", "gemini-4-neon", ["run_command", "read_file", "edit_file", "write_file"]],
  ] as const)
    test.live(
      provider + " instructions name the workspace tools its model is offered",
      () =>
        Effect.gen(function* () {
          const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
          class Coder extends AI.Process<Coder>()("Coder", {}) {}
          const asked = yield* Deferred.make<string>();
          const live = Coder.toLayer({ description: "Edit files." })`
          Work with ${AI.CodingTools}.
        `.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                HarnessLive,
                CodingTools,
                AI.DefaultModel(Scripted),
                RuntimeContext.phantom,
              ),
            ),
            Layer.provideMerge(
              Layer.mergeAll(
                nativeModel(Scripted, {
                  provider,
                  model,
                  dispatch: async ({ body }) => {
                    const text = await new globalThis.Response(
                      body instanceof Uint8Array ? body.slice() : body,
                    ).text();
                    Deferred.doneUnsafe(asked, Effect.succeed(text));
                    return new globalThis.Response(null, { status: 400 });
                  },
                }),
                localSandboxes(root),
                SqliteStorage(":memory:"),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            yield* (yield* Coder).get("one").send("Edit.");
            const sent = yield* Deferred.await(asked);
            const listed = names.map((name) => "`" + name + "`").join(", ");
            expect(sent).toContain(`Work with ${listed}.`);
            const { instructions: _, ...request } = JSON.parse(sent.replace(listed, ""));
            for (const name of names) expect(JSON.stringify(request)).toContain(name);
          }).pipe(Effect.provide(live));
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      { timeout: 15000 },
    );
  test.live(
    "coding tools share a workspace until its session is deleted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "nanocode-sandboxes-" });
        const sandboxes = localSandboxes(root);
        const live = Layer.mergeAll(
          HarnessLive,
          CodingTools,
          AI.DefaultModel(Scripted),
          RuntimeContext.phantom,
        ).pipe(Layer.provideMerge(Layer.mergeAll(model, sandboxes, SqliteStorage(":memory:"))));
        yield* Effect.gen(function* () {
          const editor = yield* Editor;
          const session = editor.get("first");
          const reply = yield* session.prompt("Write and verify the status.");
          expect(reply.text).toContain("ready");
          const entries = (yield* session.history()).items;
          expect(
            entries.flatMap(({ item }) =>
              item.type === "tool" && !item.isError ? [item.name] : [],
            ),
          ).toEqual(["Write", "Edit", "Read", "Bash"]);
          const [first] = yield* fs.readDirectory(root);
          const second = yield* editor.get("second").prompt("Write second status.");
          expect(second.text).toContain("second");
          const firstAgain = yield* session.prompt("verify isolation");
          expect(firstAgain.text).toContain("ready");
          const secondAgain = yield* editor.get("second").prompt("verify isolation");
          expect(secondAgain.text).toContain("second");
          expect(yield* fs.readDirectory(root)).toHaveLength(2);
          yield* editor.delete("first");
          const remaining = yield* fs.readDirectory(root);
          expect(remaining).toHaveLength(1);
          expect(remaining).not.toContain(first);
          expect(yield* fs.readFileString(path.join(root, remaining[0]!, file))).toBe("second");
        }).pipe(Effect.provide(EditorLive.pipe(Layer.provideMerge(live))));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 15000 },
  );
});
