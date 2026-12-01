import * as Prove from "@alchemy.run/formal-effect/Prove";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layer as Declared } from "./conformance/declared.ts";
import { Payment } from "./fixtures/Fees.ts";
import { Noted } from "./fixtures/Noted.ts";
import { Input } from "./fixtures/Unread.ts";

const source = new URL("./fixtures/Fees.ts", import.meta.url);

it.effect("a function is read on every path, and agrees with the real one on each", () =>
  Effect.gen(function* () {
    const [pay] = yield* Prove.functions({ source, functions: { pay: Payment } });
    expect(pay).toMatchObject({
      name: "pay",
      complete: true,
      unread: [],
      uncompared: 0,
      differs: [],
    });
    expect(pay!.paths).toBeGreaterThan(1);
    expect(pay!.compared).toBe(pay!.paths);
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, Declared))),
);

it.effect(
  "a function the prover cannot read is reported where it stops, not run as one it does not look inside",
  () =>
    Effect.gen(function* () {
      const [half] = yield* Prove.functions({
        source: new URL("./fixtures/Unread.ts", import.meta.url),
        functions: { half: Input },
      });
      expect(half!.unread).toEqual([
        expect.objectContaining({
          line: 6,
          reason: expect.stringMatching(/^compares a division with a number that may not be whole/),
        }),
      ]);
      expect(half!.compared).toBe(0);
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, Declared))),
);

it.effect(
  "an input of a class the caller declares is one of its instances, its fields read where the code reads them",
  () =>
    Effect.gen(function* () {
      const [textOf] = yield* Prove.functions({
        source: new URL("./fixtures/Noted.ts", import.meta.url),
        functions: { textOf: Noted },
      });
      expect(textOf).toMatchObject({ unread: [], differs: [], uncompared: 0 });
      expect(textOf!.compared).toBeGreaterThan(0);
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, Declared))),
);
