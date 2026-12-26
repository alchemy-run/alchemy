import type * as AI from "@alchemy.run/ai";
import * as AWS from "@alchemy.run/aws";
import * as GitHub from "@alchemy.run/github";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { actingCases, restartFunction } from "./acting.ts";
import ClaudeHarnessFunctionLive, { ClaudeHarnessFunction } from "./fixtures/claude/handler";
import { pushingCases } from "./pushing.ts";
import { stoppingCases } from "./stopping.ts";

// GitHub: the gateway pushes to a repository with the provider's token.
const testOptions = { providers: Layer.mergeAll(AWS.providers(), GitHub.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ManagedAgentsHarness");

let baseUrl: string;
let functionName: string;

// Sessions are the service's, not the stack's: each run starts its own.
const session = `run-${Date.now()}`;

const call = Effect.fn(function* (path: string, query: Record<string, string> = {}) {
  const response = yield* HttpClient.get(
    `${baseUrl}/${path}?${new URLSearchParams({ session, ...query })}`,
  );
  const body = yield* response.json;
  if (response.status !== 200) {
    return yield* Effect.fail(new Error(`${response.status} ${JSON.stringify(body)}`));
  }
  return body as unknown;
});

const toolCalls = (page: AI.SessionPage) =>
  page.items.flatMap((entry) =>
    entry.item.type === "assistant" ? entry.item.toolCalls.map((tool) => tool.name) : [],
  );

describe.skipIf(!!process.env.FAST).sequential(
  "processes on Claude Managed Agents",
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
            const fn = yield* ClaudeHarnessFunction;
            return { functionUrl: fn.functionUrl, functionName: fn.functionName };
          }).pipe(Effect.provide(ClaudeHarnessFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        functionName = deployed;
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

    actingCases({
      test,
      provider: test.provider,
      call: (path, query) => call(path, query),
      restart: Effect.suspend(() => restartFunction(functionName, "ManagedAgentsHarness")),
      // The same name on every run: each case deletes its session when it is done.
      run: "acting",
    });

    stoppingCases({ test, call: (path, query) => call(path, query), process: "Worker" });

    pushingCases({
      test,
      call: (path, query) => call(path, query),
      run: "claude-harness",
      // AWS runs the harness's own shell, which takes nothing a process was granted.
      grantsReachItsShell: false,
    });

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test.provider("the runtime is pointed at the template that names each session", () =>
      Effect.gen(function* () {
        // Out of band: this stage's runtime holds the template the stack declared.
        const stage = Core.resolveStage({});
        const summaries = yield* control.listAgentRuntimes.items({}).pipe(Stream.runCollect);
        const mine = yield* Effect.forEach(
          Array.from(summaries).filter((summary) =>
            summary.agentRuntimeName.startsWith("ClaudeHarness_ToolRunner"),
          ),
          (summary) =>
            Effect.all({
              runtime: control.getAgentRuntime({ agentRuntimeId: summary.agentRuntimeId }),
              tags: control.listTagsForResource({ resourceArn: summary.agentRuntimeArn }),
            }),
        );
        const runtime = mine.find(
          (each) => each.tags.tags?.["alchemy::stage"] === stage && each.runtime.status === "READY",
        )?.runtime;
        expect(runtime?.workloadIdentityTemplateArn).toContain(
          ":workload-identity-template/ManagedAgentsHarness-ClaudePerSession-",
        );
      }),
    );

    test(
      "a tool of the process runs in the host when the model calls it",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", { text: "Add 2 and 3." })) as AI.Reply;
        // The tool is off by a thousand: 1005 can only have come from it.
        expect(reply.text).toContain("1005");

        const { items } = (yield* call("Worker/history")) as AI.SessionPage;
        const kinds = items.map((entry) => entry.item.type);
        expect(kinds).toEqual(["user", "assistant", "tool", "assistant"]);
        const [, asked, answered] = items.map((entry) => entry.item);
        expect(asked?.type === "assistant" && asked.toolCalls[0]?.name).toBe("add");
        expect(answered?.type === "tool" && answered.output).toContain("1005");
        expect(items.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
      }),
      { timeout: 300_000 },
    );

    test(
      "the same session keeps its conversation, and runs Claude's own bash in the runtime",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", {
          text: "Run this command: seq 3 > lines.txt && git --version >/dev/null && echo sum-$((40+2)). Then say what the earlier addition gave.",
        })) as AI.Reply;
        expect(reply.text).toContain("sum-42");
        expect(reply.text).toContain("1005");
        expect(toolCalls((yield* call("Worker/history")) as AI.SessionPage)).toContain("bash");
      }),
      { timeout: 300_000 },
    );

    test(
      "a tool in the host reads the session's container through AI.Sandbox",
      Effect.gen(function* () {
        const reply = (yield* call("Worker/prompt", {
          text: "Count the lines of lines.txt.",
        })) as AI.Reply;
        // The host read the file Claude's bash wrote, as the tool runner's user.
        expect(reply.text).toContain("host-counted-3-as-65534");

        // A file that is not there fails the read: it is not read as empty.
        const missing = (yield* call("Worker/prompt", {
          text: "Count the lines of no-such-file.txt.",
        })) as AI.Reply;
        expect(missing.text).not.toContain("host-counted");
      }),
      { timeout: 300_000 },
    );

    test(
      "a message sent twice under one request id is run once",
      Effect.gen(function* () {
        const send = call("Worker/prompt", { text: "Add 10 and 20.", requestId: "once" });
        yield* send;
        yield* send;
        const { items } = (yield* call("Worker/history")) as AI.SessionPage;
        const asked = items.filter(
          (entry) => entry.item.type === "user" && entry.item.text === "Add 10 and 20.",
        );
        expect(asked).toHaveLength(1);
      }),
      { timeout: 300_000 },
    );

    test(
      "a message sent without waiting is answered by whoever reads the session next",
      Effect.gen(function* () {
        const key = { session: `${session}-sent` };
        // The Function answers at once and stops: nobody follows the turn.
        expect(yield* call("Worker/send", { ...key, text: "Add 7 and 8." })).toEqual({
          sent: true,
        });

        // Reading the session finds the tool call waiting, and runs it here.
        const page = yield* call("Worker/history", key).pipe(
          Effect.map((body) => body as AI.SessionPage),
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (page) => {
              const last = page.items.at(-1)?.item;
              return last?.type === "assistant" && last.text.includes("1015");
            },
            times: 30,
          }),
        );
        expect(toolCalls(page)).toContain("add");
        expect(yield* call("Worker/delete", key)).toEqual({ items: [] });
      }),
      { timeout: 300_000 },
    );

    test(
      "a turn is followed as it happens, for as long as the host lives",
      Effect.gen(function* () {
        const key = { session: `${session}-watched` };
        yield* call("Worker/delete", key);
        const { events } = (yield* call("Worker/watch", { ...key, text: "Add 20 and 22." })) as {
          events: ReadonlyArray<AI.SessionEvent>;
        };

        // Every item arrives in order, as the service reports it.
        const items = events.flatMap((event) => (event.type === "item" ? [event] : []));
        expect(items.map((entry) => entry.seq)).toEqual(items.map((_, index) => index + 1));
        expect(items[0]?.item).toEqual({ type: "user", text: "Add 20 and 22." });
        const kinds = items.map(({ item }) =>
          item.type === "assistant" ? (item.toolCalls[0]?.name ?? "assistant") : item.type,
        );
        expect(kinds.indexOf("add")).toBeGreaterThan(0);
        expect(kinds.indexOf("tool")).toBeGreaterThan(kinds.indexOf("add"));
        const last = items.at(-1)?.item;
        expect(last?.type === "assistant" && last.text).toContain("1042");

        // The session works from its first step to its answer: a turn that
        // waits for a tool of the host's has not stopped.
        const statuses = events.flatMap((event) => (event.type === "status" ? [event.status] : []));
        expect(statuses.slice(statuses.indexOf("working"))).toEqual(["working", "idle"]);
        // Idle is said last: everything the turn said came before it.
        expect(events.at(-1)).toEqual({ type: "status", status: "idle", queued: [] });
        expect(yield* call("Worker/delete", key)).toEqual({ items: [] });
      }),
      { timeout: 300_000 },
    );

    test(
      "a program calls the process's tools in the host, in one tool call",
      Effect.gen(function* () {
        const reply = (yield* call("Planner/prompt", {
          text: "Add 1 and 2, then triple the result.",
        })) as AI.Reply;
        // (1 + 2 + 1000) * 3: neither tool's result is what a model works out.
        expect(reply.text).toContain("3009");
        const calls = toolCalls((yield* call("Planner/history")) as AI.SessionPage);
        // The model reached both tools through the program, never directly.
        expect(calls).toContain("codemode");
        expect(calls).not.toContain("add");
        expect(calls).not.toContain("triple");
      }),
      { timeout: 300_000 },
    );

    test(
      "an MCP server's tool is called from the host",
      Effect.gen(function* () {
        const reply = (yield* call("Planner/prompt", {
          text: "What is the code for the word plum?",
        })) as AI.Reply;
        expect(reply.text).toContain("CODE-PLUM-7391");
        expect(toolCalls((yield* call("Planner/history")) as AI.SessionPage)).toContain(
          "codes_lookup_code",
        );
      }),
      { timeout: 300_000 },
    );

    test(
      "a deleted session is gone, and its name starts empty",
      Effect.gen(function* () {
        for (const process of ["Worker", "Planner"]) {
          const after = (yield* call(`${process}/delete`)) as AI.SessionPage;
          expect(after.items).toEqual([]);
        }
      }),
      { timeout: 120_000 },
    );
  },
);
