import { ACTION_ALL, attenuate, type Caveat } from "@alchemy.run/fly/Macaroon";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { BASE, CHAIN, CHAIN_STEPS, VECTORS } from "./fixtures/macaroon-vectors.ts";

// Every expected token is `fly tokens attenuate` output for the same token and
// caveats (see fixtures/macaroon-vectors.ts), stored without its `fm2_` label.

// A macaroon at another location, standing in for a discharge token.
const OTHER = "lJPEAQHEAQLCpW90aGVykMQgBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";
const ONE_APP =
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc4AvGFOH8QgC63mT99IB1BxKTpzoTmJoHUKyeOYUsY5OTjUbqGeSuw=";
const TWO_APPS_WINDOW =
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxlAORggUBzwAAABBMUzwAHwSSzmkcQ6DOaRxRsMQgEBzbm63JMQMP41xjKOnh6uIrRQBzAW6VzUSzr9tHxes=";

const header = (...macaroons: string[]) => `FlyV1 ${macaroons.map((m) => `fm2_${m}`).join(",")}`;
const token = (...macaroons: string[]) => Redacted.make(header(...macaroons));
const oneApp: Caveat[] = [{ type: "Apps", apps: new Map([[12_345_678, ACTION_ALL]]) }];

const narrowed = (from: Redacted.Redacted<string>, caveats: readonly Caveat[]) =>
  attenuate(from, caveats).pipe(Effect.map(Option.map(Redacted.value)));

const tags = ["unit", "local", "provider:fly"];

describe("matches `fly tokens attenuate`", () => {
  it.effect(
    "for one App, and for two Apps with a validity window",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(token(BASE), oneApp)).toEqual(Option.some(header(ONE_APP)));
        expect(
          yield* narrowed(token(BASE), [
            {
              type: "Apps",
              apps: new Map([
                [70_000_000_000, ACTION_ALL],
                [5, 0x01],
              ]),
            },
            { type: "ValidityWindow", notBefore: 1763460000, notAfter: 1763463600 },
          ]),
        ).toEqual(Option.some(header(TWO_APPS_WINDOW)));
      }),
    { tags },
  );

  // Every msgpack integer width (fixint, uint8/16/32/64) in App ids, actions and
  // windows; map and caveat-array headers either side of their 16-entry switch.
  for (const [name, caveats, expected] of VECTORS) {
    it.effect(
      name,
      () =>
        Effect.gen(function* () {
          expect(yield* narrowed(token(BASE), caveats)).toEqual(Option.some(header(expected)));
        }),
      { tags },
    );
  }

  it.effect(
    "narrowing a narrowed token, step by step past 16 caveat entries",
    () =>
      Effect.gen(function* () {
        let current = BASE;
        for (const [i, caveat] of CHAIN.entries()) {
          const next = yield* narrowed(token(current), [caveat]);
          expect(next).toEqual(Option.some(header(CHAIN_STEPS[i]!)));
          current = CHAIN_STEPS[i]!;
        }
      }),
    { tags },
  );

  it.effect(
    "adding caveats in one call or one at a time gives the same token",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(token(BASE), CHAIN)).toEqual(
          Option.some(header(CHAIN_STEPS.at(-1)!)),
        );
      }),
    { tags },
  );

  it.effect(
    "no caveats leaves the token as it is",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(token(BASE), [])).toEqual(Option.some(header(BASE)));
        expect(yield* narrowed(token(ONE_APP), [])).toEqual(Option.some(header(ONE_APP)));
      }),
    { tags },
  );
});

describe("reads every token header flyctl reads", () => {
  for (const [name, raw] of [
    ["without the FlyV1 scheme", `fm2_${BASE}`],
    ["with a Bearer scheme", `Bearer FlyV1 fm2_${BASE}`],
    ["with surrounding whitespace", `  FlyV1 fm2_${BASE}\n`],
    ["with an fm1r label", `FlyV1 fm1r_${BASE}`],
    ["with an fm1a label", `FlyV1 fm1a_${BASE}`],
  ] as const) {
    it.effect(
      name,
      () =>
        Effect.gen(function* () {
          expect(yield* narrowed(Redacted.make(raw), oneApp)).toEqual(Option.some(header(ONE_APP)));
        }),
      { tags },
    );
  }
});

describe("a token of several macaroons", () => {
  it.effect(
    "narrows every permission macaroon",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(token(BASE, BASE), oneApp)).toEqual(
          Option.some(header(ONE_APP, ONE_APP)),
        );
      }),
    { tags },
  );

  it.effect(
    "puts discharge macaroons after the permission ones, unchanged",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(token(OTHER, BASE), oneApp)).toEqual(
          Option.some(header(ONE_APP, OTHER)),
        );
        expect(yield* narrowed(token(BASE, OTHER), oneApp)).toEqual(
          Option.some(header(ONE_APP, OTHER)),
        );
      }),
    { tags },
  );

  it.effect(
    "drops OAuth parts, wherever they sit",
    () =>
      Effect.gen(function* () {
        expect(yield* narrowed(Redacted.make(`FlyV1 fm2_${BASE},fo1_abc`), oneApp)).toEqual(
          Option.some(header(ONE_APP)),
        );
        expect(yield* narrowed(Redacted.make(`FlyV1 fo1_abc,fm2_${BASE}`), oneApp)).toEqual(
          Option.some(header(ONE_APP)),
        );
      }),
    { tags },
  );
});

describe("leaves a token it can't narrow alone", () => {
  for (const [name, raw] of [
    ["a legacy personal token", "a-legacy-personal-token"],
    ["an empty token", ""],
    ["only a discharge macaroon", header(OTHER)],
    ["only an OAuth token", "FlyV1 fo1_abc"],
    ["an unknown label", `FlyV1 fm9_${BASE}`],
    ["a part without a label", `FlyV1 ${BASE}`],
    ["bad base64", `FlyV1 fm2_${BASE},fm2_not*base64`],
    ["a truncated macaroon", header(BASE.slice(0, 40))],
    ["a macaroon missing its tail", header(BASE.slice(0, -48))],
  ] as const) {
    it.effect(
      name,
      () =>
        Effect.gen(function* () {
          expect(yield* narrowed(Redacted.make(raw), oneApp)).toEqual(Option.none());
        }),
      { tags },
    );
  }

  for (const [name, caveat] of [
    ["a negative App id", { type: "Apps", apps: new Map([[-1, ACTION_ALL]]) }],
    ["a fractional App id", { type: "Apps", apps: new Map([[1.5, ACTION_ALL]]) }],
    ["an unsafe App id", { type: "Apps", apps: new Map([[2 ** 53, ACTION_ALL]]) }],
    ["a negative action", { type: "Apps", apps: new Map([[1, -1]]) }],
    ["a NaN window", { type: "ValidityWindow", notBefore: Number.NaN, notAfter: 2 }],
    ["an infinite window", { type: "ValidityWindow", notBefore: 1, notAfter: Infinity }],
    ["a fractional window", { type: "ValidityWindow", notBefore: 1.5, notAfter: 2 }],
  ] as const satisfies ReadonlyArray<readonly [string, Caveat]>) {
    it.effect(
      `when a caveat holds ${name}`,
      () =>
        Effect.gen(function* () {
          expect(yield* narrowed(token(BASE), [...oneApp, caveat])).toEqual(Option.none());
        }),
      { tags },
    );
  }
});
