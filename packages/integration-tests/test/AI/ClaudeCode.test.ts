import type * as AI from "@alchemy.run/ai";
import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ClaudeCodeFunctionLive, { ClaudeCodeFunction } from "./fixtures/claude-code/handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClaudeCode");

let baseUrl: string;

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
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const fn = yield* ClaudeCodeFunction;
            return { functionUrl: fn.functionUrl };
          }).pipe(Effect.provide(ClaudeCodeFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        yield* call("ping").pipe(
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
        yield* call("delete");
      }),
      { timeout: 1_200_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "Claude Code runs a command in the session's sandbox, as the sandbox's role",
      Effect.gen(function* () {
        const reply = (yield* call("prompt", {
          text: "Run this command: echo cc-$((6*7))",
        })) as AI.Reply;
        expect(reply.text).toContain("cc-42");

        // The transcript is Claude Code's own session file, read from the sandbox.
        const { items } = (yield* call("history")) as AI.SessionPage;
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
        const reply = (yield* call("prompt", {
          text: "Without running anything: what did that command print? Reply with only that.",
        })) as AI.Reply;
        expect(reply.text).toContain("cc-42");
      }),
      { timeout: 300_000 },
    );

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        expect(yield* call("delete")).toEqual({ items: [] });
      }),
      { timeout: 180_000 },
    );
  },
);
