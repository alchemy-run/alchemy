import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import AgentSessionFunctionLive, { AgentSessionFunction } from "./fixtures/agent-session/handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "BedrockAgentSession");

let baseUrl: string;

interface Turn {
  readonly session: string;
  readonly found?: string;
  readonly missing?: string;
  readonly status: string;
  readonly followed: ReadonlyArray<{
    readonly type: string;
    readonly name?: string;
    readonly stop_reason?: { readonly type: string };
    readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  }>;
  readonly listed: ReadonlyArray<string>;
}

describe.skipIf(!!process.env.FAST).sequential(
  "Bedrock CreateAgentSession",
  {
    tags: [
      "provider:aws",
      "provider:aws:bedrock",
      "provider:aws:bedrockagentcore",
      "provider:aws:lambda",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const fn = yield* AgentSessionFunction;
            return { functionUrl: fn.functionUrl };
          }).pipe(Effect.provide(AgentSessionFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        yield* HttpClient.get(`${baseUrl}/ping`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.void
              : Effect.flatMap(response.text, (body) =>
                  Effect.fail(new Error(`${response.status} ${body}`)),
                ),
          ),
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
      }),
      { timeout: 900_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "an agent runs a command in the runtime, and the session can be deleted",
      Effect.gen(function* () {
        const stage = Core.resolveStage({}).replace(/[^a-zA-Z0-9]/g, "-");
        const query = new URLSearchParams({
          agent: `alchemy-test-${stage}`,
          // Sessions are the service's, not the stack's: each run starts its own.
          run: String(Date.now()),
          prompt: "Run: echo alchemy-$((6*7)) | tee /workspace/marker.txt",
        });
        const response = yield* HttpClient.get(`${baseUrl}/turn?${query}`);
        const turn = (yield* response.json) as unknown as Turn;
        expect(response.status).toBe(200);

        const types = turn.followed.map((event) => event.type);
        // The built-in bash tool ran in the session's container on the runtime.
        expect(turn.followed.find((event) => event.type === "agent.tool_use")?.name).toBe("bash");
        expect(types).toContain("user.tool_result");
        const said = turn.followed
          .filter((event) => event.type === "agent.message")
          .flatMap((event) => event.content ?? [])
          .map((block) => block.text ?? "")
          .join("");
        expect(said).toContain("alchemy-42");
        expect(turn.followed.at(-1)?.stop_reason?.type).toBe("end_turn");
        expect(turn.status).toBe("idle");
        // A session is found again by its title, and only by its own.
        expect(turn.found).toBe(turn.session);
        expect(turn.missing).toBeUndefined();
        // What was streamed is what the service stored.
        expect(turn.listed).toContain("agent.tool_use");
        expect(turn.listed).toContain("session.status_idle");

        // The session's id names its container on the runtime: a command the
        // host runs there sees the file the agent's bash wrote.
        const exec = yield* HttpClient.get(
          `${baseUrl}/exec?${new URLSearchParams({ session: turn.session, command: "cat /workspace/marker.txt" })}`,
        );
        expect(JSON.stringify(yield* exec.json)).toContain("alchemy-42");

        const deleted = yield* HttpClient.get(`${baseUrl}/delete?session=${turn.session}`);
        expect(yield* deleted.json).toEqual({});
      }),
      { timeout: 300_000 },
    );
  },
);
