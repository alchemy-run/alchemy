import type * as AI from "@alchemy.run/ai";
import * as AWS from "@alchemy.run/aws";
import * as GitHub from "@alchemy.run/github";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { actingCases, restartFunction } from "./acting.ts";
import AgentCoreHarnessFunctionLive, {
  AgentCoreHarnessFunction,
} from "./fixtures/agentcore/handler";
import { pushingCases } from "./pushing.ts";
import { stoppingCases } from "./stopping.ts";

// GitHub: the gateway pushes to a repository with the provider's token.
const testOptions = { providers: Layer.mergeAll(AWS.providers(), GitHub.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "AgentCoreHarness");

let baseUrl: string;
let functionName: string;

// A session is a session of the harness, not a resource of the stack: the
// name is the same on every run, and the suite deletes it first and last.
const session = "suite";

const call = Effect.fn(function* (path: string, query: Record<string, string> = {}) {
  const response = yield* HttpClient.get(
    `${baseUrl}/${path}?${new URLSearchParams({ session, ...query })}`,
  );
  const body = yield* response.text;
  if (response.status !== 200) return yield* Effect.fail(new Error(`${response.status} ${body}`));
  return JSON.parse(body) as unknown;
});

const toolCalls = (page: AI.SessionPage) =>
  page.items.flatMap((entry) =>
    entry.item.type === "assistant" ? entry.item.toolCalls.map((each) => each.name) : [],
  );

describe.skipIf(!!process.env.FAST).sequential(
  "processes on an AgentCore harness",
  {
    tags: [
      "provider:aws",
      "provider:aws:bedrock",
      "provider:aws:bedrockagentcore",
      "provider:aws:lambda",
      "provider:github",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl, functionName: deployed } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const fn = yield* AgentCoreHarnessFunction;
            return { functionUrl: fn.functionUrl, functionName: fn.functionName };
          }).pipe(Effect.provide(AgentCoreHarnessFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        functionName = deployed;
        yield* call("ping").pipe(
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
        yield* call("Worker/delete");
        yield* call("Planner/delete");
      }),
      { timeout: 1_200_000 },
    );

    actingCases({
      test,
      provider: test.provider,
      call: (path, query) => call(path, query),
      restart: Effect.suspend(() => restartFunction(functionName, "AgentCoreHarness")),
      // The same name on every run: each case deletes its session when it is done.
      run: "acting",
    });

    stoppingCases({ test, call: (path, query) => call(path, query), process: "Worker" });

    pushingCases({
      test,
      call: (path, query) => call(path, query),
      run: "agentcore-harness",
      // AWS runs the harness's own shell, which takes nothing a process was granted.
      grantsReachItsShell: false,
    });

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 900_000 });

    test(
      "the harness runs a command with its own shell, in the session's microVM",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", {
          text: "Run this command: echo ac-$((6*7))",
        })) as AI.Reply;
        expect(reply.text).toContain("ac-42");

        const page = (yield* call("Worker/history")) as AI.SessionPage;
        expect(page.items[0]?.item).toEqual({
          type: "user",
          text: "Run this command: echo ac-$((6*7))",
        });
        expect(toolCalls(page)).toContain("shell");
        const printed = page.items.find((entry) => entry.item.type === "tool");
        expect(printed?.item.type === "tool" && printed.item.output).toContain("ac-42");
        expect(page.items.map((entry) => entry.seq)).toEqual(
          page.items.map((_, index) => index + 1),
        );
      }),
      { timeout: 300_000 },
    );

    test(
      "a tool of the host's runs in the host: the harness stops and hands it the call",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", { text: "Add 2 and 3." })) as AI.Reply;
        // Only the host's handler adds the thousand.
        expect(reply.text).toContain("1005");

        const page = (yield* call("Worker/history")) as AI.SessionPage;
        expect(toolCalls(page)).toContain("add");
        const result = page.items.find(
          (entry) => entry.item.type === "tool" && entry.item.name === "add",
        );
        expect(result?.item.type === "tool" && result.item.output).toContain("1005");
      }),
      { timeout: 300_000 },
    );

    test(
      "a host tool's AI.Sandbox is the microVM the harness's shell works in",
      Effect.gen(function* () {
        yield* call("Worker/prompt", {
          text: "Run this command: printf 'a\\nb\\nc\\n' > /tmp/lines.txt && echo written",
        });
        const reply = (yield* call("Worker/prompt", {
          text: "Count the lines of /tmp/lines.txt.",
        })) as AI.Reply;
        expect(reply.text).toContain("host-counted-3");
      }),
      { timeout: 300_000 },
    );

    test(
      "a later message continues the same session of the harness",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", {
          text: "Without calling anything: what number did the addition give? Reply with only that.",
        })) as AI.Reply;
        expect(reply.text).toContain("1005");
      }),
      { timeout: 300_000 },
    );

    test(
      "a program's calls run in the host",
      Effect.gen(function* () {
        const reply = (yield* call("Planner/prompt", {
          text: "Add 2 and 3, then triple the result.",
        })) as AI.Reply;
        // (2 + 3 + 1000) * 3, which only the host's tools give.
        expect(reply.text).toContain("3015");
        expect(toolCalls((yield* call("Planner/history")) as AI.SessionPage)).toContain("codemode");
      }),
      { timeout: 300_000 },
    );

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        expect(yield* call("Worker/delete")).toEqual({ items: [] });
        expect(yield* call("Planner/delete")).toEqual({ items: [] });
        const reply = (yield* call("Worker/prompt", {
          text: "Without calling anything: what number did the addition give? If you do not know, reply with only the word unknown.",
        })) as AI.Reply;
        expect(reply.text.toLowerCase()).toContain("unknown");
        yield* call("Worker/delete");
      }),
      { timeout: 300_000 },
    );
  },
);
