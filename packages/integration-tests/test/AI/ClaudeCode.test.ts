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
import ClaudeCodeFunctionLive, { ClaudeCodeFunction } from "./fixtures/claude-code/handler";
import { pushingCases } from "./pushing.ts";
import { stoppingCases } from "./stopping.ts";

// GitHub: the gateway pushes to a repository with the provider's token.
const testOptions = { providers: Layer.mergeAll(AWS.providers(), GitHub.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClaudeCode");

let baseUrl: string;
let functionName: string;

// A session is a sandbox of the runtime, not a resource of the stack: the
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

describe.skipIf(!!process.env.FAST).sequential(
  "processes on Claude Code",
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
            const fn = yield* ClaudeCodeFunction;
            return { functionUrl: fn.functionUrl, functionName: fn.functionName };
          }).pipe(Effect.provide(ClaudeCodeFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        functionName = deployed;
        yield* call("ping").pipe(
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
        yield* call("Coder/delete");
        yield* call("Planner/delete");
      }),
      { timeout: 1_200_000 },
    );

    actingCases({
      test,
      provider: test.provider,
      call: (path, query) => call(path, query),
      restart: Effect.suspend(() => restartFunction(functionName, "ClaudeCode")),
      // The same name on every run: each case deletes its session when it is done.
      run: "acting",
    });

    stoppingCases({ test, call: (path, query) => call(path, query), process: "Coder" });

    pushingCases({
      test,
      call: (path, query) => call(path, query),
      run: "claude-code",
      // Claude Code runs as a command of the session's sandbox, with what it was granted.
      grantsReachItsShell: true,
    });

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "Claude Code runs a command in the session's sandbox, as the sandbox's role",
      Effect.gen(function* () {
        const reply = (yield* call("Coder/prompt", {
          text: "Run this command: echo cc-$((6*7))",
        })) as AI.Reply;
        expect(reply.text).toContain("cc-42");

        // The transcript is Claude Code's own session file, read from the sandbox.
        const { items } = (yield* call("Coder/history")) as AI.SessionPage;
        expect(items[0]?.item).toEqual({
          type: "user",
          text: "Run this command: echo cc-$((6*7))",
        });
        const ran = items.find(
          (entry) => entry.item.type === "assistant" && entry.item.toolCalls[0]?.name === "Bash",
        );
        expect(ran).toBeDefined();
        const printed = items.find((entry) => entry.item.type === "tool");
        expect(printed?.item.type === "tool" && printed.item.output).toContain("cc-42");
        expect(items.map((entry) => entry.seq)).toEqual(items.map((_, index) => index + 1));
      }),
      { timeout: 300_000 },
    );

    test(
      "a later message continues the same Claude Code session",
      Effect.gen(function* () {
        const reply = (yield* call("Coder/prompt", {
          text: "Without running anything: what did that command print? Reply with only that.",
        })) as AI.Reply;
        expect(reply.text).toContain("cc-42");
      }),
      { timeout: 300_000 },
    );

    test(
      "a tool of the host's runs in the host, called from Claude Code in the sandbox",
      Effect.gen(function* () {
        const reply = (yield* call("Coder/prompt", { text: "Add 2 and 3." })) as AI.Reply;
        // Only the host's handler adds the thousand.
        expect(reply.text).toContain("1005");

        const { items } = (yield* call("Coder/history")) as AI.SessionPage;
        expect(
          items.flatMap((entry) =>
            entry.item.type === "assistant" ? entry.item.toolCalls.map((each) => each.name) : [],
          ),
        ).toContain("mcp__host__add");
      }),
      { timeout: 300_000 },
    );

    test(
      "a host tool's AI.Sandbox is the sandbox Claude Code works in",
      Effect.gen(function* () {
        yield* call("Coder/prompt", {
          text: "Run this command: printf 'a\\nb\\nc\\n' > lines.txt && echo written",
        });
        const reply = (yield* call("Coder/prompt", {
          text: "Count the lines of lines.txt.",
        })) as AI.Reply;
        expect(reply.text).toContain("host-counted-3");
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

        const { items } = (yield* call("Planner/history")) as AI.SessionPage;
        expect(
          items.flatMap((entry) =>
            entry.item.type === "assistant" ? entry.item.toolCalls.map((each) => each.name) : [],
          ),
        ).toContain("mcp__host__codemode");
      }),
      { timeout: 300_000 },
    );

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        expect(yield* call("Coder/delete")).toEqual({ items: [] });
        expect(yield* call("Planner/delete")).toEqual({ items: [] });
      }),
      { timeout: 180_000 },
    );
  },
);
