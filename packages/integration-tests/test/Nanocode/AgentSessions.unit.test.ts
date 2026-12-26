import * as AI from "@alchemy.run/ai";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import {
  fromExecutionContext,
  WorkerExecutionContext,
} from "@alchemy.run/cloudflare/Workers/WorkerRuntime";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { makeToolService, type ToolWorker } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";
import { expect, test } from "@alchemy.run/test";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as RequestContext from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { SandboxGrantTypeId, type SandboxGrantable } from "alchemy/Sandbox";
import { LanguageModel } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { recording } from "../AI/fixtures/recording.ts";
import { Art, Vision, vision, draw } from "./fixtures/Vision.ts";

const toolRequest =
  (service: Effect.Success<ReturnType<typeof makeToolService>>) => (path: string, body?: unknown) =>
    service.fetch.pipe(
      Effect.provideService(
        Request.HttpServerRequest,
        Request.fromWeb(
          new globalThis.Request(
            "https://tools/" + path,
            body === undefined ? {} : { method: "POST", body: JSON.stringify(body) },
          ),
        ),
      ),
      Effect.map((response) => Response.toWeb(response)),
    );

class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}
class Guide extends (AI.Process<Guide>()("Guide", {
  description: "Procedure",
})`Consult ${Art}. Read with ${AI.Read} before editing as ${AI.Self}.`) {}
class Steps extends (AI.Process<Steps>()("Steps", {
  description: "How to answer",
})`Answer from the checklist.`) {}
interface Push extends Binding.Service<Push, "Test.Push", () => Effect.Effect<SandboxGrantable>> {}
const Push = Binding.Service<Push>("Test.Push");

test.effect(
  "a Split process in Code Mode follows another, and keeps its own tools apart",
  () => {
    const probe = (name: string) =>
      AI.Tool(
        name,
        { description: name, parameters: Schema.Struct({}), success: Schema.String },
        () => Effect.succeed(name),
      );
    const engineer = Engineer.toLayer({ description: "Engineer" });
    const options = {
      main: import.meta.url,
      provider: "claude" as const,
      model: Vision,
      token: Redacted.make("test"),
    };
    const agent = AgentSessions(
      "Agent",
      engineer`Use ${AI.CodeMode(probe("lookup"))}. Follow ${Steps}.`,
      options,
      vision(draw),
    );
    const { declaration } = agent;
    expect(declaration?.codeMode).toBe(true);
    expect(() =>
      AgentSessions(
        "Agent",
        engineer`Use ${AI.CodeMode(probe("lookup"))} and ${probe("direct")}. Follow ${Steps}.`,
        options,
        vision(draw),
      ),
    ).toThrow("whole session");
    const OtherSteps = (() => {
      class Steps extends (AI.Process<Steps>()("Steps", {
        description: "Steps",
      })`Answer from memory.`) {}
      return Steps;
    })();
    class Loop extends (AI.Process<Loop>()("Loop", {
      description: "Loop",
    })`Follow ${(): AI.InlineProcess<string, never> => Loop as never}.`) {}
    expect(() =>
      AgentSessions("Agent", engineer`Follow ${Steps} or ${OtherSteps}.`, options, Layer.empty),
    ).toThrow('Two processes named "Steps"');
    expect(() => AgentSessions("Agent", engineer`Follow ${Loop}.`, options, Layer.empty)).toThrow(
      "Loop mentions Loop",
    );
    expect(() =>
      AgentSessions("Agent", engineer`Follow ${Steps}, then ${Steps}.`, options, Layer.empty),
    ).not.toThrow();
    return Effect.gen(function* () {
      const service = yield* makeToolService([], { declaration }, vision(draw));
      const response = yield* toolRequest(service)("declaration");
      const catalog = (yield* Effect.promise(() => response.json())) as {
        tools: { name: string }[];
      };
      expect(catalog.tools.map(({ name }) => name).sort()).toEqual(["follow_engineer", "lookup"]);
    }).pipe(
      Effect.provideService(WorkerEnvironment, {} as never),
      Effect.provide(RuntimeContext.phantom),
      Effect.scoped,
    );
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.live(
  "Split processes resolve grants privately, follow inline prose, and recover without repeating writes",
  () => {
    const commands: string[] = [];
    const removed: string[] = [];
    const opened: string[] = [];
    let leases = 0;
    /** The session is deleted while its sandbox is still being opened. */
    let deleting = false;
    let checks = 0;
    const sandboxes = Layer.succeed(AI.Sandboxes, {
      open: (key) =>
        Effect.sync(() => {
          opened.push(key);
          if (key.includes("deleted")) deleting = true;
          return {
            start: () => Effect.die("unexpected"),
            exec: (_, options) =>
              Effect.sync(() => {
                commands.push(options?.env?.GRANT ?? "");
                return { exitCode: 0, stdout: "pushed", stderr: "" };
              }),
          };
        }),
      suspend: () => Effect.void,
      remove: (key) => Effect.sync(() => removed.push(key)),
    });
    const live = Layer.merge(
      vision(draw),
      Layer.succeed(Push, () =>
        Effect.succeed({
          [SandboxGrantTypeId]: {
            mention: Effect.succeed("git push"),
            sandbox: (env) => Effect.succeed({ env: { ...env, GRANT: "private" } }),
          },
        }),
      ),
    );
    const recover = () =>
      Effect.succeed({
        status: "confirmed" as const,
        receipt: { exitCode: 0, stdout: "receipt", stderr: "" },
      });
    const agent = AgentSessions(
      "Agent",
      Engineer.toLayer({
        description: "Engineer",
      })`Follow ${Guide} and use ${AI.Bash} for ${Push()}.`,
      {
        main: import.meta.url,
        provider: "effect",
        model: Vision,
        token: Redacted.make("test"),
        sandboxes,
        mcp: { art: Worker.ref("Art") },
        recover,
      },
      live,
    );
    const declaration = agent.declaration!;
    const authority = { account_id: "account", session_name: "Engineer/demo", session_id: "id" };
    const call = {
      authority,
      context: { call_id: "first" },
      stateBinding: declaration.binding,
      name: "bash",
      input: { command: "git push" },
    };
    return Effect.gen(function* () {
      const service = yield* makeToolService([], { declaration, sandboxes, recover }, live);
      const request = toolRequest(service);
      const json = (path: string, body?: unknown) =>
        request(path, body).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.json())),
        );
      const catalog = (yield* json("declaration")) as {
        instructions: string;
        tools: { name: string }[];
        limits: { vision: { maxTokens: number } };
      };
      expect(catalog.instructions).toContain("git push");
      expect(JSON.stringify(catalog)).not.toContain("private");
      expect(catalog.tools.map((tool) => tool.name).sort()).toEqual([
        "bash",
        "follow_engineer",
        "read",
      ]);
      expect(catalog.limits.vision.maxTokens).toBe(8192);
      expect(
        yield* json("call", { ...call, name: "follow_engineer", input: { process: "Guide" } }),
      ).toMatchObject({ instructions: "Consult `art`. Read with `read` before editing as Guide." });
      expect((yield* request("call", { ...call, name: "write" })).status).toBe(404);
      expect(yield* json("call", call)).toMatchObject({ stdout: "pushed" });
      expect(agent.recover).toBe(true);
      expect(yield* json("recover", call)).toMatchObject({ stdout: "receipt" });
      expect(commands).toEqual(["private"]);
      const expired = yield* request("call", {
        ...call,
        authority: { ...authority, session_id: "expired" },
      });
      expect(expired.status).toBe(422);
      expect(yield* Effect.promise(() => expired.text())).toContain("Inactive Nanocode workspace");
      expect((yield* request("remove", authority)).status).toBe(204);
      expect(opened).toHaveLength(1);
      expect(leases).toBe(2);
      expect(removed).toEqual(opened);

      // The delete's own removal ran before the sandbox existed, so the call removes it.
      const late = yield* request("call", {
        ...call,
        authority: { ...authority, session_id: "deleted" },
      });
      expect(late.status).toBe(422);
      expect(yield* Effect.promise(() => late.text())).toContain("Nanocode session was deleted");
      expect(opened).toHaveLength(2);
      expect(removed).toEqual(opened);
      expect(checks).toBe(3);
      expect(commands).toEqual(["private"]);
    }).pipe(
      Effect.provideService(WorkerEnvironment, {
        [declaration.binding]: {
          idFromName: (name: string) => name,
          getByName: () => ({
            alchemyWorkspace: async (id: string) => {
              leases++;
              if (id === "expired") throw new Error("Inactive Nanocode workspace");
              return leases;
            },
            alchemyDeleted: async () => {
              checks++;
              if (checks === 2) throw new Error("Network connection lost");
              return deleting;
            },
          }),
        },
      }),
      Effect.provideService(
        WorkerExecutionContext,
        fromExecutionContext({ waitUntil: () => {} } as never),
      ),
      Effect.provide(RuntimeContext.phantom),
    );
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a declared process names the coding tools of the workspace that serves them",
  () => {
    class Coder extends AI.Process<Coder>()("Coder", {}) {}
    const process = Coder.toLayer({ description: "Edit" })`Work with ${AI.CodingTools}.`;
    const sandboxes = Layer.succeed(AI.Sandboxes, {
      open: () => Effect.die("unexpected"),
      suspend: () => Effect.void,
      remove: () => Effect.void,
    });
    const options = {
      main: import.meta.url,
      model: Vision,
      token: Redacted.make("test"),
    };
    const instructions = (agent: Pick<ToolWorker, "declaration">) =>
      Effect.gen(function* () {
        const { prepare } = agent.declaration!;
        return yield* (yield* prepare(yield* Effect.context<never>())).instructions;
      });
    return Effect.gen(function* () {
      expect(
        yield* instructions(
          AgentSessions("Native", process, { ...options, provider: "effect" }, vision(draw)),
        ),
      ).toBe("Work with `Bash`, `Read`, `Edit`, `Write`.");
      expect(
        yield* instructions(
          AgentSessions(
            "Sandboxed",
            process,
            { ...options, provider: "effect", sandboxes },
            vision(draw),
          ),
        ),
      ).toBe("Work with `bash`, `read`, `edit`, `write`, `grep`, `glob`.");
    }).pipe(Effect.provide([RuntimeContext.phantom, vision(draw)]));
  },
  { tags: ["unit", "provider:nanocode"] },
);

for (const provider of ["claude", "effect"] as const)
  test.effect(
    `a guarded model needs no mention where its type is checked, on the ${provider} provider`,
    () => {
      class Owner extends RequestContext.make<Owner>()("Notes/Owner", Schema.String) {}
      class Identity extends RpcMiddleware.Service<Identity, { provides: Owner }>()("Id") {}
      class Guarded extends AI.Model<Guarded>()("claude-haiku-5-5", { middleware: [Identity] }) {}
      class Notes extends AI.Process<Notes>()("Notes", { as: [Owner] }) {}
      const process = Notes.toLayer({ description: "Notes" })`Take notes.`;
      const options = { main: import.meta.url, model: Guarded, token: Redacted.make("test") };
      const model = Guarded.layer(Layer.effect(LanguageModel.LanguageModel, Effect.die("unused")));
      const agent =
        provider === "effect"
          ? AgentSessions("Notes", process, { ...options, provider }, model)
          : AgentSessions("Notes", process, { ...options, provider }, Layer.empty);
      return Effect.gen(function* () {
        const { instructions } = yield* agent.declaration!.prepare(yield* Effect.context<never>());
        expect(yield* instructions).toBe("Take notes.");
      }).pipe(
        Effect.provide(provider === "effect" ? model : Layer.empty),
        Effect.provide(RuntimeContext.phantom),
      );
    },
    { tags: ["unit", "provider:nanocode"] },
  );

test.effect(
  "a child is started as the caller, who can send only to a child that acts as them",
  () => {
    class Owner extends RequestContext.make<Owner>()("Notes/Owner", Schema.String) {}
    class Notes extends AI.Process<Notes>()("Notes", { as: [Owner] }) {}
    const agent = AgentSessions(
      "NotesAgent",
      Notes.toLayer({ description: "Notes" })`Delegate to ${AI.Self}.`,
      {
        main: import.meta.url,
        provider: "effect",
        model: Vision,
        token: Redacted.make("test"),
      },
      vision(draw),
    );
    const declaration = agent.declaration!;
    const actor = { [Owner.key]: "ada" };
    /** Who the child acts as. */
    let child = "eve";
    let generation = "first";
    /** Who takes the child's key once it said who it acts as. */
    let next: string | undefined;
    const starts: unknown[] = [];
    const turns: unknown[] = [];
    const env = {
      [declaration.binding]: {
        getByName: () => ({ alchemyActor: async () => actor }),
      },
      NanocodeProcess_Notes_Start: {
        fetch: async (request: globalThis.Request) => {
          expect(new URL(request.url).pathname).toBe("/sessions/Notes%2Fchild/alchemy");
          expect(request.redirect).toBe("manual");
          const body = (await request.json()) as {
            check?: boolean;
            actor: Record<string, string>;
          };
          starts.push(body);
          if (!body.check) return new globalThis.Response(null, { status: 204 });
          if (body.actor[Owner.key] !== child)
            return new globalThis.Response(null, { status: 403 });
          const answer = globalThis.Response.json({ generation });
          if (next !== undefined) [child, generation] = [next, "second"];
          return answer;
        },
      },
      NanocodeProcess_Notes_: {
        fetch: async (request: globalThis.Request) => {
          const meant = request.headers.get("alchemy-session-generation");
          if (meant !== null && meant !== generation)
            return globalThis.Response.json({ error: "session deleted" }, { status: 410 });
          if (request.url.endsWith("?exists")) return globalThis.Response.json({ exists: true });
          if (request.method === "GET") return globalThis.Response.json({ result: "vision" });
          const body = await request.json();
          if (request.url.endsWith("/alchemy"))
            return globalThis.Response.json({
              result: { model: "vision", bound: false },
              generation,
            });
          expect(meant).toBe(generation);
          turns.push(body);
          return globalThis.Response.json(
            { request_id: "child", status: "queued" },
            { status: 202 },
          );
        },
      },
    };
    const host = { workerName: Output.literal("runner"), bind: () => () => Effect.void };
    const sessions = SplitSessions<Notes, "Notes", Worker, Owner>(Notes, {
      declaration,
      runner: Worker,
      provider: "claude",
      model: "vision",
      models: ["vision"],
    }).pipe(Layer.orDie);
    return Effect.gen(function* () {
      const service = yield* makeToolService(
        [],
        { declaration },
        Layer.merge(vision(draw), sessions),
      );
      const invoke = (name: string) =>
        toolRequest(service)("call", {
          name,
          input: { text: "Take notes", session: "child" },
          context: { call_id: "first" },
          stateBinding: declaration.binding,
          authority: { account_id: "account", session_name: "Notes/first", session_id: "id" },
        }).pipe(Effect.flatMap((response) => Effect.promise(() => response.json())));
      child = "ada";
      expect(yield* invoke("start_notes")).toEqual({ session: "child" });
      child = "eve";
      expect(yield* invoke("send_notes")).toEqual({ sent: false });
      expect(starts).toEqual([
        { actor, model: "vision" },
        { actor, model: "vision", check: true },
        { actor, model: "vision", check: true },
      ]);
      expect(turns).toMatchObject([
        { request_id: "start", prompt: "Take notes", claude_orchestration: "direct" },
      ]);

      // The same from a parent another harness runs, where nothing else says who it acts as.
      class Parent extends AI.Process<Parent>()("Parent", { as: [Owner] }) {}
      const harness = recording();
      yield* Effect.gen(function* () {
        const parent = yield* Parent;
        yield* parent.start("ada", { as: Owner.context("ada") });
        yield* parent.start("eve", { as: Owner.context("eve") });
        yield* parent.get("ada").send("Begin.");
        const from = (caller: string, tool: string) =>
          Effect.map(
            harness.call(
              tool,
              { text: "More", session: "child" },
              "from-" + caller,
              "Parent/" + caller,
            ),
            (answer) => answer.structured,
          );
        child = "ada";
        expect(yield* from("ada", "start_notes")).toEqual({ session: "child" });
        expect(yield* from("ada", "send_notes")).toEqual({ sent: true });
        expect(yield* from("eve", "send_notes")).toEqual({ sent: false });
        // Eve's child takes the key right after Ada's said who it acts as.
        next = "eve";
        for (const tool of ["send_notes", "start_notes"]) {
          [child, generation] = ["ada", "first"];
          yield* Effect.exit(from("ada", tool));
          expect(child).toBe("eve");
        }
      }).pipe(
        Effect.provide(
          Parent.toLayer({ description: "Parent" })`Delegate to ${Notes}.`.pipe(
            Layer.provide(sessions),
            Layer.provide(Layer.merge(harness.layer, AI.DefaultModel(Vision))),
            Layer.provide(vision(draw)),
          ),
        ),
      );
      expect(turns.slice(1)).toMatchObject([
        { request_id: "start", prompt: "More" },
        { request_id: "from-ada", prompt: "More" },
      ]);
    }).pipe(
      Effect.provideService(WorkerEnvironment, env),
      Effect.provide([
        Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
        RuntimeContext.phantom,
      ]),
    );
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a declared tool failure rejects the native host call with its message",
  () =>
    Effect.gen(function* () {
      const reject = AI.Tool(
        "reject",
        {
          description: "Reject this request.",
          parameters: Schema.Struct({}),
          success: Schema.String,
          failure: Schema.String,
        },
        () => Effect.fail("permission denied"),
      );
      const service = yield* makeToolService([reject], {}, Layer.empty);
      const response = yield* toolRequest(service)("call", {
        name: "reject",
        input: {},
        authority: { account_id: "test", session_id: "id" },
        context: { call_id: "first" },
      });
      expect(response.status).toBe(422);
      expect(yield* Effect.promise(() => response.text())).toContain("permission denied");
    }).pipe(Effect.provideService(WorkerEnvironment, {}), Effect.provide(RuntimeContext.phantom)),
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a tool can recover from rejected workspace operations and an expired lease",
  () => {
    const probe = AI.Tool(
      "probe",
      {
        description: "Report sandbox failures.",
        parameters: Schema.Struct({}),
        success: Schema.Array(Schema.String),
      },
      Effect.fn(function* () {
        const sandbox = yield* AI.Sandbox;
        const recover = <A>(operation: Effect.Effect<A, AI.SandboxError>) =>
          operation.pipe(
            Effect.as("unexpected success"),
            Effect.catchTag("SandboxError", (error) =>
              Effect.succeed(error.operation + " " + error.message),
            ),
          );
        return yield* Effect.all([
          recover(sandbox.readFile("missing")),
          recover(sandbox.writeFile("file", "text")),
          recover(sandbox.writeFile("file", new Uint8Array())),
          recover(sandbox.exec("test")),
        ]);
      }),
    );
    const reads: string[] = [];
    const reject = async () => {
      throw new Error("sandbox unavailable");
    };
    return Effect.gen(function* () {
      const service = yield* makeToolService([probe], {}, Layer.empty);
      const invoke = (session_id: string) =>
        toolRequest(service)("call", {
          name: "probe",
          input: {},
          context: { call_id: "call" },
          stateBinding: "STATE_",
          authority: { account_id: "account", session_name: "test", session_id },
        });
      const active = yield* invoke("active");
      expect(active.status).toBe(200);
      expect(yield* Effect.promise(() => active.json())).toEqual(
        ["readFile", "writeFile", "writeFile", "exec"].map((op) => op + " sandbox unavailable"),
      );
      expect(reads).toEqual(['id:["account","test"]']);
      const expired = yield* invoke("expired");
      expect(expired.status).toBe(200);
      expect(yield* Effect.promise(() => expired.json())).toEqual(
        Array(4).fill("open sandbox unavailable"),
      );
    }).pipe(
      Effect.provideService(WorkerEnvironment, {
        STATE_: {
          getByName: (name: string) => ({
            id: "id:" + name,
            alchemyWorkspace: async (id: string) => (id === "active" ? 1 : reject()),
          }),
        },
        STATE_SANDBOX: {
          readBytes: ({ object }: { object: string }) => {
            reads.push(object);
            return reject();
          },
          write: reject,
          writeBytes: reject,
          run: reject,
        },
      }),
      Effect.provide(RuntimeContext.phantom),
    );
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a tool call from a deleted session cannot reach the state or the owner of the next one",
  () => {
    class Owner extends RequestContext.make<Owner>()("Late/Owner", Schema.String) {}
    class Late extends AI.Process<Late>()("Late", { as: [Owner] }) {}
    class Mark extends AI.ThreadState("mark", { schema: Schema.String, initial: "" }) {}
    let current = "first";
    const saved = new Map<string, unknown>();
    const mark = AI.Tool(
      "mark",
      {
        description: "Store a mark.",
        parameters: Schema.Struct({ replaced: Schema.Boolean }),
        success: Schema.String,
      },
      Effect.fn(function* ({ replaced }) {
        // The session is deleted and its name used again while the tool runs.
        if (replaced) current = "second";
        yield* Mark.set("late");
        return "stored";
      }),
    );
    const live = vision(draw);
    const agent = AgentSessions(
      "LateAgent",
      Late.toLayer({ description: "Late" })`Use ${mark}.`,
      { main: import.meta.url, provider: "effect", model: Vision, token: Redacted.make("test") },
      live,
    );
    const declaration = agent.declaration!;
    const only = (id?: string) => {
      if (id !== undefined && id !== current) throw new Error("Nanocode session was deleted");
    };
    const env = {
      [declaration.binding]: {
        getByName: () => ({
          alchemyActor: async (id?: string) => {
            only(id);
            return { [Owner.key]: "ada" };
          },
          alchemyState: async (
            action: { op: string; name: string; value?: string },
            id?: string,
          ) => {
            only(id);
            if (action.op === "get") return saved.get(action.name);
            saved.set(action.name, action.value);
            return true;
          },
        }),
      },
    };
    return Effect.gen(function* () {
      const service = yield* makeToolService([], { declaration }, live);
      const invoke = (session_id: string, replaced: boolean) =>
        toolRequest(service)("call", {
          name: "mark",
          input: { replaced },
          context: { call_id: "call" },
          stateBinding: declaration.binding,
          authority: { account_id: "account", session_name: "Late/one", session_id },
        });
      const stored = yield* invoke("first", false);
      expect(yield* Effect.promise(() => stored.json())).toBe("stored");
      expect(saved.size).toBe(1);
      saved.clear();
      expect((yield* invoke("first", true)).status).toBe(500);
      expect((yield* invoke("first", false)).status).toBe(500);
      expect(saved.size).toBe(0);
    }).pipe(Effect.provideService(WorkerEnvironment, env), Effect.provide(RuntimeContext.phantom));
  },
  { tags: ["unit", "provider:nanocode"] },
);
