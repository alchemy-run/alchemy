import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import type * as Source from "@alchemy.run/formal-effect/Source";
import type { Node } from "@alchemy.run/formal-effect/Value";
import * as Value from "@alchemy.run/formal-effect/Value";
import { expect, it } from "@effect/vitest";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

// The interpreter's helpers, on what no file the tables write gives them.

it("what a module holds is the value the prover holds of it", () => {
  expect(Interpreter.fromHost(true, "flag")).toEqual(Value.bool(true));
  expect(Interpreter.fromHost(2n, "big")).toEqual({ _tag: "Big", value: 2n });
  expect(Interpreter.fromHost(null, "none")).toEqual(Value.nil);
  expect(Interpreter.fromHost(undefined, "absent")).toEqual(Value.undef);
  expect(Interpreter.fromHost({ n: 1 }, "record")._tag).toBe("Host");
});

it("a value that is not a class is not one of the library's", () => {
  expect(Interpreter.extendsOneOf({}, [Data.Class])).toBe(false);
  expect(Interpreter.tagOfClass({})).toBeUndefined();
  // A class the library describes is an error where its description says so.
  expect(Interpreter.isError({ error: true })).toBe(true);
  expect(Interpreter.isError(null)).toBe(false);
});

it("a template of plain parts is plain, and a key is named by what it is", () => {
  const identifier = { type: "Identifier", name: "n" } as unknown as Node;
  expect(
    Interpreter.isPlain({ type: "TemplateLiteral", expressions: [identifier] } as unknown as Node),
  ).toBe(true);
  expect(Interpreter.keyNameOf({ type: "Literal", value: 1 } as unknown as Node)).toBe("1");
  expect(Interpreter.keyNameOf({ type: "TemplateLiteral" } as unknown as Node)).toBeUndefined();
});

it.effect("a real number known to be whole is added, taken and multiplied as a whole one is", () =>
  Effect.gen(function* () {
    // Whole numbers added up, however many, come to a whole number: a prover of sums gives
    // the solver a real one for it, and says it is whole.
    const interpreter = yield* Interpreter.make({} as Source.Loader, new Value.Run([]));
    const sum: Value.V = { _tag: "Term", term: { sort: "Real", text: "sum" }, whole: true };
    const other: Value.V = { _tag: "Term", term: { sort: "Real", text: "other" }, whole: true };
    const env = {
      module: { path: "sums.ts", lineStarts: [0], source: "" },
      scope: {
        variables: new Map<string, Value.V>([
          ["sum", sum],
          ["other", other],
          ["count", Value.term("Int", "count")],
          ["any", Value.term("Real", "any")],
        ]),
        parent: undefined,
      },
    } as unknown as Value.Env;
    const applied = (operator: string, left: string, right: string) =>
      interpreter.evaluate(
        {
          type: "BinaryExpression",
          operator,
          start: 0,
          end: 1,
          left: { type: "Identifier", name: left, start: 0, end: 1 },
          right: { type: "Identifier", name: right, start: 0, end: 1 },
        } as unknown as Node,
        env,
      );
    expect(yield* applied("+", "sum", "other")).toEqual({
      _tag: "Term",
      term: { sort: "Real", text: "(+ sum other)" },
      whole: true,
    });
    expect(yield* applied("-", "sum", "count")).toEqual({
      _tag: "Term",
      term: { sort: "Real", text: "(- sum (to_real count))" },
      whole: true,
    });
    // Comparing says nothing of being whole.
    expect(yield* applied("<=", "sum", "other")).toEqual(Value.term("Bool", "(<= sum other)"));
    // A real number nothing says is whole is still not added: JavaScript rounds it.
    const unread = yield* Effect.flip(applied("+", "sum", "any"));
    expect(unread).toMatchObject({ reason: expect.stringMatching(/may not be whole/) });
  }),
);
