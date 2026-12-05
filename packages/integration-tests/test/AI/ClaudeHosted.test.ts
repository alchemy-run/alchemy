import type * as AI from "@alchemy.run/ai";
import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ClaudeHostedServiceLive, { ClaudeHostedService } from "./hosted/claude/service.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClaudeHosted", import.meta.url);

let baseUrl = "";

const call = Effect.fn(function* (path: string, query: Record<string, string> = {}) {
  const response = yield* HttpClient.get(`${baseUrl}/${path}?${new URLSearchParams(query)}`);
  const body = yield* response.text;
  if (response.status !== 200) return yield* Effect.fail(new Error(`${response.status} ${body}`));
  return JSON.parse(body) as unknown;
});

interface Seen {
  readonly status: AI.SessionStatus;
  readonly items: ReadonlyArray<AI.SessionEntry>;
}

const toolCalls = (items: ReadonlyArray<AI.SessionEntry>) =>
  items.flatMap((entry) =>
    entry.item.type === "assistant" ? entry.item.toolCalls.map((each) => each.name) : [],
  );

// Sessions of Claude Managed Agents on a host that outlives every request:
// an ECS Service, one Fargate task behind its own load balancer.
describe.skipIf(!!process.env.FAST).sequential(
  "processes on Claude Managed Agents, on a server that outlives its requests",
  {
    tags: [
      "provider:aws",
      "provider:aws:bedrock",
      "provider:aws:bedrockagentcore",
      "provider:aws:ecs",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const service = yield* ClaudeHostedService;
            return { url: service.url };
          }).pipe(Effect.provide(ClaudeHostedServiceLive)),
        );
        baseUrl = String(url).replace(/\/+$/, "");
        // The load balancer takes a moment to send requests to the task.
        yield* call("ready/x").pipe(
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 60 }),
        );
        // The names are the same on every run: the suite deletes them first and last.
        yield* call("delete/sent").pipe(
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 30 }),
        );
        yield* call("delete/watched");
      }),
      { timeout: 2_400_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 1_800_000 });

    test(
      "a message sent without waiting is worked through by the server, which no request holds open",
      Effect.gen(function* () {
        expect(yield* call("send/sent", { text: "Add 7 and 8." })).toEqual({ sent: true });

        // Nothing asks for the answer: the server's harness follows the
        // turn and runs the tool, and the session comes to rest.
        const seen = yield* call("session/sent").pipe(
          Effect.map((body) => body as Seen),
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (seen) => {
              const last = seen.items.at(-1)?.item;
              return seen.status === "idle" && last?.type === "assistant" && last.text !== "";
            },
            times: 40,
          }),
        );
        expect(toolCalls(seen.items)).toContain("add");
        const last = seen.items.at(-1)?.item;
        // Only the server's handler adds the thousand.
        expect(last?.type === "assistant" && last.text).toContain("1015");
      }),
      { timeout: 300_000 },
    );

    test(
      "a turn is followed as it happens",
      Effect.gen(function* () {
        yield* call("send/watched", { text: "Run this command: echo host-$((6*7))" });
        const { events } = (yield* call("events/watched")) as {
          events: ReadonlyArray<AI.SessionEvent>;
        };
        const items = events.flatMap((event) => (event.type === "item" ? [event] : []));
        expect(items.map((entry) => entry.seq)).toEqual(items.map((_, index) => index + 1));
        // Claude's own bash, in the session's container.
        const printed = items.find((entry) => entry.item.type === "tool");
        expect(printed?.item.type === "tool" && printed.item.output).toContain("host-42");
        // Idle is said last: everything the turn said came before it.
        expect(events.at(-1)).toMatchObject({ type: "status", status: "idle" });
      }),
      { timeout: 300_000 },
    );

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        yield* call("delete/sent");
        yield* call("delete/watched");
        expect(((yield* call("session/sent")) as Seen).items).toEqual([]);
      }),
      { timeout: 180_000 },
    );
  },
);
