import * as AI from "@alchemy.run/ai";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { makeToolService } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";
import { expect, test } from "@alchemy.run/test";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import * as RequestContext from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { SandboxGrantTypeId, type SandboxGrantable } from "alchemy/Sandbox";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { hostTool } from "../../../nanocode/src/internal/runnerServices.ts";
import { Art, Vision, vision, draw } from "./fixtures/Vision.ts";

class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}
class Guide extends (AI.Process<Guide>()("Guide", {
  description: "Procedure",
})`Read with ${AI.Read} before editing as ${AI.Self}.`) {}
interface Push extends Binding.Service<Push, "Test.Push", () => Effect.Effect<SandboxGrantable>> {}
const Push = Binding.Service<Push>("Test.Push");

test.effect(
  "Split processes resolve grants privately, follow inline prose, and recover without repeating writes",
  () => {
    const commands: string[] = [];
    const removed: string[] = [];
    const opened: string[] = [];
    const sandboxes = Layer.succeed(AI.Sandboxes, {
      open: (key) =>
        Effect.sync(() => {
          opened.push(key);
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
      })`Consult ${Art}. Follow ${Guide} and use ${AI.Bash} for ${Push()}.`,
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
      const request = (path: string, body?: unknown) =>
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
      const json = (path: string, body?: unknown) =>
        request(path, body).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.json())),
        );
      const catalog = yield* json("declaration");
      expect(catalog.instructions).toContain("git push");
      expect(catalog.instructions).toContain("Consult `art`");
      expect(JSON.stringify(catalog)).not.toContain("private");
      expect(catalog.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
        "bash",
        "follow_engineer",
        "read",
      ]);
      expect(catalog.limits.vision.maxTokens).toBe(8192);
      expect(
        yield* json("call", { ...call, name: "follow_engineer", input: { process: "Guide" } }),
      ).toMatchObject({ instructions: "Read with `read` before editing as Guide." });
      expect((yield* request("call", { ...call, name: "write" })).status).toBe(404);
      expect(yield* json("call", call)).toMatchObject({ stdout: "pushed" });
      expect(agent.recover).toBe(true);
      expect(yield* json("recover", call)).toMatchObject({ stdout: "receipt" });
      expect(commands).toEqual(["private"]);
      expect((yield* request("remove", authority)).status).toBe(204);
      expect(opened).toHaveLength(1);
      expect(removed).toEqual(opened);
    }).pipe(
      Effect.provideService(WorkerEnvironment, {
        [declaration.binding]: {
          idFromName: (name: string) => name,
          get: () => ({ alchemyWorkspace: async () => 1 }),
        },
      }),
      Effect.provide(RuntimeContext.phantom),
    );
  },
);

test.effect(
  "Self starts a child as the caller and refuses to send to another owner's child",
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
    const starts: unknown[] = [];
    const turns: unknown[] = [];
    const env = {
      [declaration.binding]: {
        idFromName: (name: string) => name,
        get: () => ({ alchemyActor: async () => actor }),
      },
      NotesNanocodeRunnerStart: {
        fetch: async (request: globalThis.Request) => {
          const body = await request.json();
          starts.push(body);
          return new globalThis.Response(null, { status: body.check ? 403 : 204 });
        },
      },
      NotesNanocodeRunner: {
        fetch: async (request: globalThis.Request) => {
          if (request.method === "GET") return globalThis.Response.json({ result: "vision" });
          turns.push(await request.json());
          return globalThis.Response.json({ status: "queued" }, { status: 202 });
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
        service.fetch.pipe(
          Effect.provideService(
            Request.HttpServerRequest,
            Request.fromWeb(
              new globalThis.Request("https://tools/call", {
                method: "POST",
                body: JSON.stringify({
                  name,
                  input: { text: "Take notes", session: "child" },
                  context: { call_id: "first" },
                  stateBinding: declaration.binding,
                  authority: {
                    account_id: "account",
                    session_name: "Notes/first",
                    session_id: "id",
                  },
                }),
              }),
            ),
          ),
          Effect.flatMap((response) => Effect.promise(() => Response.toWeb(response).json())),
        );
      expect(yield* invoke("start_notes")).toEqual({ session: "child" });
      expect(yield* invoke("send_notes")).toEqual({ sent: false });
      expect(starts).toEqual([
        { actor, model: "vision" },
        { actor, model: "vision", check: true },
      ]);
      expect(turns).toMatchObject([
        { request_id: "start", prompt: "Take notes", claude_orchestration: "direct" },
      ]);
    }).pipe(
      Effect.provideService(WorkerEnvironment, env),
      Effect.provide([
        Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
        RuntimeContext.phantom,
      ]),
    );
  },
);

test.effect("a declared tool failure rejects the native host call with its message", () =>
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
    const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
    const tools = {
      fetch: (request: globalThis.Request) =>
        run(
          service.fetch.pipe(
            Effect.provideService(Request.HttpServerRequest, Request.fromWeb(request)),
            Effect.map((response) => Response.toWeb(response)),
          ),
        ),
    };
    const call = {
      name: "reject",
      input: {},
      authority: { account_id: "test", session_id: "id" },
      context: {
        session_id: "id",
        call_id: "first",
        turn_id: null,
        model: "vision",
        instruction_revision: null,
        origin: null,
        subagent: null,
      },
    };
    const outcome = yield* Effect.flip(
      Effect.tryPromise((signal) => hostTool("call", call, { TOOLS: tools }, signal)),
    );
    expect(outcome.cause).toBeInstanceOf(Error);
    expect(String(outcome.cause)).toContain("permission denied");
  }).pipe(Effect.provideService(WorkerEnvironment, {}), Effect.provide(RuntimeContext.phantom)),
);
