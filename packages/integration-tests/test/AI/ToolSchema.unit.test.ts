import * as AI from "@alchemy.run/ai";
import {
  callTool,
  parametersJsonSchema,
  ToolCall,
  type ToolHandler,
  type ToolSpec,
} from "@alchemy.run/ai/Tool";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class Add extends AI.Tool<Add>()("add", {
  description: "Add two numbers.",
  parameters: Schema.Struct({
    a: Schema.Number,
    more: Schema.Array(Schema.Struct({ b: Schema.optional(Schema.Number) })),
  }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

class Ping extends AI.Tool<Ping>()("ping", {
  description: "Takes nothing.",
  parameters: Schema.Struct({}),
  success: Schema.Struct({ ok: Schema.Boolean }),
}) {}

describe("the schema a model is given for a tool", { tags: ["unit"] }, () => {
  test("a tool that takes nothing takes an object with no properties", () => {
    // Effect describes a struct with no fields as anything that is not
    // null, which Claude Managed Agents refuses for a tool.
    expect(parametersJsonSchema(Ping.spec)).toEqual({ type: "object", properties: {} });
    expect(parametersJsonSchema(Ping.spec, { numbers: "plain" })).toEqual({
      type: "object",
      properties: {},
    });
  });

  test("asked for plain numbers, a number is a number, wherever it sits", () => {
    const schema = parametersJsonSchema(Add.spec, { numbers: "plain" });
    expect(schema).toMatchObject({
      properties: {
        a: { type: "number" },
        // An optional number may be left out or null, and is otherwise a number.
        more: { items: { properties: { b: { anyOf: [{ type: "number" }, { type: "null" }] } } } },
      },
    });
    // No string is offered in a number's place: Claude would send one, and it would not decode.
    expect(JSON.stringify(schema)).not.toContain("NaN");
  });

  test("otherwise the schema is Effect's own, which other models are steered by", () => {
    expect(JSON.stringify(parametersJsonSchema(Add.spec))).toContain("NaN");
  });

  test.effect("what the schema offers is what the tool's arguments decode from", () =>
    Effect.gen(function* () {
      const result = yield* callTool(
        Add.spec,
        (({ a, more }: { a: number; more: ReadonlyArray<{ b?: number }> }) =>
          Effect.succeed({
            sum: more.reduce((sum, each) => sum + (each.b ?? 0), a),
          })) as ToolHandler<ToolSpec>,
        { a: 2, more: [{ b: 3 }, {}] },
      ).pipe(
        Effect.provideService(ToolCall, { conversationId: "c", callId: "1" }),
        Effect.provideService(RuntimeContext, {} as never),
        Effect.provideService(AI.Sandbox, {} as never),
        Effect.provideService(AI.ThreadStateStore, {} as never),
      );
      expect(result).toEqual({ text: '{"sum":5}', structured: { sum: 5 }, isError: false });
    }),
  );
});
