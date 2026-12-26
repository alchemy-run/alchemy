import * as AI from "@alchemy.run/ai";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

class Model extends AI.Model<Model>()("test") {}

const run = (
  options: AI.HarnessTraceOptions = {},
  queued = false,
  broken = false,
  overlap = false,
) =>
  Effect.gen(function* () {
    const spans: Tracer.NativeSpan[] = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const entries: AI.SessionEntry[] = [
      {
        seq: 1,
        item: { type: "tool", name: "old", callId: "old", output: "private", isError: false },
      },
    ];
    const send = (text: string) =>
      Effect.sync(() => {
        const offset = entries.length - 1;
        entries.push(
          { seq: offset + 2, item: { type: "user", text } },
          {
            seq: offset + 3,
            item: {
              type: "assistant",
              text: "",
              toolCalls: [{ id: "a", name: "lookup", input: { city: "Oslo" } }],
            },
          },
          {
            seq: offset + 4,
            item: { type: "tool", name: "lookup", callId: "a", output: "snow", isError: false },
          },
          {
            seq: offset + 5,
            item: {
              type: "assistant",
              text: text === "second" ? "another" : "reply",
              toolCalls: [],
            },
          },
        );
      });
    const session: AI.EngineSession = {
      exists: Effect.succeed(true),
      open: () => Effect.succeed("id"),
      send,
      steer: send,
      prompt: (text) => send(text).pipe(Effect.as({ text: "reply" })),
      interrupt: Effect.void,
      withdraw: () => Effect.void,
      delete: Effect.void,
      history: (opts) =>
        broken
          ? Effect.die("unavailable")
          : Effect.succeed({
              items:
                opts?.order === "desc"
                  ? entries.slice(-1)
                  : entries.filter((x) => x.seq > (opts?.after ?? 0)),
            }),
      events: () =>
        Stream.fromEffect(
          Effect.yieldNow.pipe(Effect.as({ type: "status", status: "idle", queued: [] } as const)),
        ),
    };
    const harness = Layer.succeed(AI.Harness, {
      engine: "test",
      add: () => Effect.void,
      open: Effect.succeed({
        session: () => session,
        toolName: () => "lookup",
        values: {
          get: () => Effect.succeed(undefined),
          put: () => Effect.void,
          delete: () => Effect.void,
        },
      }),
    }).pipe(AI.withTraces(options));
    yield* Effect.gen(function* () {
      const engine = yield* (yield* AI.Harness).open;
      const chat = engine.session("private-name", { instructions: "", model: Model, tools: [] });
      if (queued) {
        yield* chat.send("question");
        if (overlap) yield* chat.send("second");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
      } else expect((yield* chat.prompt("question")).text).toBe("reply");
    }).pipe(
      Effect.withSpan("request"),
      Effect.provide(harness),
      Effect.provide(RuntimeContext.phantom),
      Effect.provideService(Tracer.Tracer, tracer),
    );
    return spans;
  });
describe("harness telemetry", { tags: ["unit"] }, () => {
  test.live("inherits the request trace and omits text by default", () =>
    Effect.gen(function* () {
      const spans = yield* run();
      const parent = spans.find((s) => s.name === "request")!;
      const agent = spans.find((s) => s.name === "invoke_agent test")!;
      const tool = spans.find((s) => s.name === "execute_tool lookup")!;
      expect(agent.traceId).toBe(parent.traceId);
      expect(tool.traceId).toBe(agent.traceId);
      expect(tool.parent).toMatchObject({ _tag: "Some", value: { spanId: agent.spanId } });
      expect(agent.attributes.has("gen_ai.input.messages")).toBe(false);
      expect(tool.attributes.has("gen_ai.tool.call.result")).toBe(false);
      expect(spans.some((s) => s.name === "execute_tool old")).toBe(false);
    }),
  );
  test.live("applies the policy separately to each field", () =>
    Effect.gen(function* () {
      const spans = yield* run({
        content: ({ kind, text }) => (kind === "prompt" ? "masked" : text),
      });
      const agent = spans.find((s) => s.name === "invoke_agent test")!;
      const tool = spans.find((s) => s.name === "execute_tool lookup")!;
      expect(agent.attributes.get("gen_ai.input.messages")).toContain("masked");
      expect(agent.attributes.get("gen_ai.output.messages")).toContain("reply");
      expect(tool.attributes.get("gen_ai.tool.call.arguments")).toContain("Oslo");
      expect(tool.attributes.get("gen_ai.tool.call.result")).toBe("snow");
    }),
  );
  test.live("observes queued work without replaying prior tools", () =>
    Effect.gen(function* () {
      const spans = yield* run({ content: ({ text }) => text }, true);
      expect(
        spans.find((s) => s.name === "agent response")?.attributes.get("gen_ai.output.messages"),
      ).toContain("reply");
      expect(spans.filter((s) => s.name.startsWith("execute_tool"))).toHaveLength(1);
    }),
  );
  test.live("a broken redactor or history read leaves the reply intact", () =>
    Effect.gen(function* () {
      const spans = yield* run(
        {
          content: () => {
            throw Error("broken");
          },
        },
        false,
        true,
      );
      expect(
        spans.find((s) => s.name === "invoke_agent test")?.attributes.has("gen_ai.input.messages"),
      ).toBe(false);
    }),
  );
  test.live("pairs each queued reply with its own submission", () =>
    Effect.gen(function* () {
      const spans = yield* run({ content: ({ text }) => text }, true, false, true);
      const responses = spans.filter((s) => s.name === "agent response");
      expect(responses).toHaveLength(2);
      for (const span of responses) {
        const parent = span.parent._tag === "Some" ? span.parent.value.spanId : undefined;
        const task = spans.find((s) => s.spanId === parent)!;
        const question = String(task.attributes.get("gen_ai.input.messages"));
        expect(span.attributes.get("gen_ai.output.messages")).toContain(
          question.includes("second") ? "another" : "reply",
        );
        expect(
          spans.filter(
            (s) =>
              s.name === "execute_tool lookup" &&
              s.parent._tag === "Some" &&
              s.parent.value.spanId === span.spanId,
          ),
        ).toHaveLength(1);
      }
    }),
  );
});
