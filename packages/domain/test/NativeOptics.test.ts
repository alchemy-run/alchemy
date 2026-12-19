import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as badge from "./fixtures/optics/Badge.model.ts";
import * as lid from "./fixtures/optics/Lid.model.ts";
import * as teller from "./fixtures/optics/Teller.model.ts";

// Models written with effect/Optic and the helpers a schema carries: a tagged union's
// guards, match and cases, `Predicate.isTagged`, a schema's `make`. Each holds one command
// that breaks a rule, which has to be found, and the rest has to be proved.

const source = (name: string) => new URL(`./fixtures/optics/${name}.model.ts`, import.meta.url);

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));

it.effect(
  "a tagged union's guards, match, matchOrElse, isAnyOf and cases are run, and Predicate.isTagged",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(teller.Tellers, {
        source: source("Teller"),
        apis: [teller.TellersApi],
        depth: 3,
      });
      expect(report.unread ?? []).toEqual([]);
      // Rush serves whoever is not there: the queue goes below nothing, which the rule
      // refuses and the schema of the state does too. Nothing is proved of an aggregate a
      // command takes out of its schema.
      expect(standings(report)).toEqual({
        "Teller.NeverNegative": "broken",
        "Teller.ServingNeverStops": "checked",
      });
      const [broken, checked] = report.rules;
      expect(broken?.trace?.map((step) => step.split(" ")[0])).toEqual(["OpenTeller", "Rush"]);
      expect(checked?.unproved).toContain("Rush is not shown to leave a state its schema allows");
      // Without Rush, both rules are proved of every state and every command, and no search
      // is left to run.
      const tidy = yield* Native.check(teller.TidyTellers, {
        source: source("Teller"),
        apis: [teller.TidyTellersApi],
      });
      expect(tidy.unread ?? []).toEqual([]);
      expect(standings(tidy)).toEqual({
        "TidyTeller.NeverNegative": "proved",
        "TidyTeller.ServingNeverStops": "proved",
      });
      expect(tidy.states).toBe(1);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a value of the module the engine could not make is reported with why, not as undeclared",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(badge.Badges, {
        source: source("Badge"),
        apis: [badge.BadgesApi],
      });
      const unread = (report.unread ?? []).join("\n");
      expect(unread).not.toContain("not declared in the model's file");
      expect(unread).toContain(
        "points, which the engine did not make: Badge.model.ts:15: card, which the engine did not make: Badge.model.ts:14: an optic's .compose",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a state that holds an Option is proved of, and a command that breaks a rule of it is found",
  () =>
    Effect.gen(function* () {
      const tidy = yield* Native.check(lid.TidyLids, {
        source: source("Lid"),
        apis: [lid.TidyLidsApi],
      });
      expect(tidy.unread ?? []).toEqual([]);
      expect(tidy.rules.map((rule) => rule.unproved)).toEqual([undefined, undefined]);
      expect(standings(tidy)).toEqual({
        "TidyLid.OpenedAtAMoment": "proved",
        "TidyLid.TurnsNeverNegative": "proved",
      });
      // Force opens it at a moment that is none: found, and the other rule still proved.
      const report = yield* Native.check(lid.Lids, { source: source("Lid"), apis: [lid.LidsApi] });
      expect(report.unread ?? []).toEqual([]);
      expect(standings(report)).toEqual({
        "Lid.OpenedAtAMoment": "broken",
        "Lid.TurnsNeverNegative": "proved",
      });
      expect(report.rules[0]?.trace?.at(-1)).toContain("Force");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
