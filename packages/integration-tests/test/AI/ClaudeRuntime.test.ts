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
import ClaudeRuntimeCallerLive, { ClaudeRuntimeCaller } from "./fixtures/claude-runtime/caller.ts";
import ClaudeRuntimeLive, { ClaudeRuntime } from "./fixtures/claude-runtime/program.ts";
import { pushingCases } from "./pushing.ts";

// GitHub: the gateway pushes to a repository with the provider's token.
const testOptions = { providers: Layer.mergeAll(AWS.providers(), GitHub.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClaudeRuntime");

let baseUrl: string;

// A session is a microVM of the runtime, not a resource of the stack: the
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
  "processes on Claude Code, hosted on an AgentCore Runtime",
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
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            yield* ClaudeRuntime;
            const caller = yield* ClaudeRuntimeCaller;
            return { functionUrl: caller.functionUrl };
          }).pipe(Effect.provide(Layer.mergeAll(ClaudeRuntimeLive, ClaudeRuntimeCallerLive))),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        yield* call("ping").pipe(
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
        // A new session starts a microVM, and a role's new policy takes a moment.
        yield* call("Coder/delete").pipe(
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
        );
      }),
      { timeout: 1_200_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "Claude Code runs a command in the microVM the program runs in",
      Effect.gen(function* () {
        const reply = (yield* call("Coder/prompt", {
          text: "Run this command: echo cc-$((6*7))",
        })) as AI.Reply;
        expect(reply.text).toContain("cc-42");

        // The transcript is Claude Code's own session file, on the session's storage.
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
      "a tool of the program's runs in the program, called from Claude Code beside it",
      Effect.gen(function* () {
        const reply = (yield* call("Coder/prompt", { text: "Add 2 and 3." })) as AI.Reply;
        // Only the program's handler adds the thousand.
        expect(reply.text).toContain("1005");
      }),
      { timeout: 300_000 },
    );

    test(
      "a tool's AI.Sandbox is the directory Claude Code works in",
      Effect.gen(function* () {
        yield* call("Coder/prompt", {
          text: "Run this command: printf 'a\\nb\\nc\\n' > lines.txt && echo written",
        });
        const reply = (yield* call("Coder/prompt", {
          text: "Count the lines of lines.txt.",
        })) as AI.Reply;
        expect(reply.text).toContain("program-counted-3");
      }),
      { timeout: 300_000 },
    );

    pushingCases({
      test,
      call: (path, query) => call(path, query),
      run: "claude-runtime",
      // Claude Code runs as a process of the microVM, with what its process was granted.
      grantsReachItsShell: true,
    });

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        expect(yield* call("Coder/delete")).toEqual({ items: [] });
      }),
      { timeout: 180_000 },
    );
  },
);
