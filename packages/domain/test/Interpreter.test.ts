import * as Interpreter from "@alchemy.run/domain/Prove/internal/Interpreter";
import type { Loader } from "@alchemy.run/domain/Prove/internal/Source";
import type { Node } from "@alchemy.run/domain/Prove/internal/Value";
import * as Value from "@alchemy.run/domain/Prove/internal/Value";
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

it.effect("a whole number written into a string is its decimal text, not an uninterpreted function", () =>
  Effect.gen(function* () {
    // A loader that is never used: this expression imports nothing.
    const loader: Loader = {
      load: () => Effect.die("not loaded in this test"),
      adopt: () => {},
      parse: () => Effect.die("not parsed in this test"),
      opaque: () => undefined,
      opaques: () => [],
      assume: () => {},
      resolve: () => Effect.succeed(undefined),
      runtime: () => Effect.succeed(undefined),
    };
    const interpreter = Interpreter.make(loader, new Value.Run([]));
    const module = {
      path: "test.ts",
      source: "",
      lineStarts: [0],
      program: {} as Node,
      declarations: new Map(),
      imports: new Map(),
      stars: [],
      resolved: new Map(),
      exports: {},
    } satisfies Value.Module;
    const env: Value.Env = {
      scope: { variables: new Map([["n", Value.term("Int", "n")]]), parent: undefined },
      module,
    };
    const node = {
      type: "BinaryExpression",
      operator: "+",
      left: { type: "Identifier", name: "n" },
      right: { type: "Literal", value: ":" },
    } as unknown as Node;
    const result = yield* interpreter.evaluate(node, env);
    expect(result._tag).toBe("Term");
    if (result._tag !== "Term") return;
    // A whole number's text is `str.from_int` of the number, with the sign
    // written out: the solver reads the text exactly, so a template over a
    // number (see #4153) is not an uninterpreted `String of Int` it gives up on.
    expect(result.term.text).toContain("str.from_int");
    expect(result.term.text).not.toContain("String of Int");
  }));
