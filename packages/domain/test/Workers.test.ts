import * as Explore from "@alchemy.run/domain/Explore";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import { Club, ClubApi } from "./fixtures/Club.model.ts";
import { Ladder, LadderApi } from "./fixtures/Ladder.model.ts";
import { Mall, MallApi } from "./fixtures/Mall.model.ts";
import { Ropes, RopesApi } from "./fixtures/Rope.model.ts";
import { Shop, ShopApi } from "./fixtures/Shop.model.ts";
import { Tills, TillsApi } from "./fixtures/Till.model.ts";

// The longest sequences of a search are nearly all of it, and nothing goes on
// from them: with `workers` they are run in several processes at once. What
// the search finds may not depend on that.

const explore = (model: Model.Any, api: Api.Any, file: string, depth: number, workers: number) => {
  const source = new URL(`./fixtures/${file}.model.ts`, import.meta.url);
  return Explore.report(model, {
    source,
    apis: [api],
    depth,
    ...(workers > 1 ? { workers: { count: workers, apis: [source] } } : {}),
  });
};

/** What a search found: every rule and outcome, with how many commands its story takes. */
const found = (report: Explore.ModelReport) => ({
  complete: report.complete,
  truncated: report.truncated,
  exhausted: report.exhausted,
  invariants: report.invariants.map((rule) => [rule.aggregate, rule.name, rule.broken?.length]),
  rules: report.rules.map((rule) => [rule.name, rule.broken?.length]),
  eventually: report.eventually.map((rule) => [rule.name, rule.broken?.length]),
  sometimes: report.sometimes.map((rule) => [rule.name, rule.reached?.length]),
  outcomes: report.outcomes.map((outcome) => [
    outcome.aggregate,
    outcome.command,
    outcome.kind,
    outcome.tag,
    outcome.story?.length,
  ]),
  reached: report.reached.map((state) => [state.aggregate, state.tag, state.story?.length]),
  endings: report.endings.map((ending) => [ending.saga, ending.ending, ending.story?.length]),
  failures: report.failures.map((failure) => [failure.policy, failure.tag]),
  followed: report.followed,
  idle: report.idle,
  systems: report.systems,
  repeated: report.repeated,
  sagas: report.sagas,
  unstarted: report.unstarted,
  unread: report.unread.length,
  disagreements: report.disagreements,
});

const models: ReadonlyArray<readonly [Model.Any, Api.Any, string, number]> = [
  [Ladder, LadderApi, "Ladder", 6],
  [Ropes, RopesApi, "Rope", 5],
  [Club, ClubApi, "Club", 4],
  [Mall, MallApi, "Mall", 3],
  [Shop, ShopApi, "Shop", 3],
  [Tills, TillsApi, "Till", 4],
];

it.effect(
  "a search run in several processes finds what one run in this one finds",
  () =>
    Effect.gen(function* () {
      for (const [model, api, file, depth] of models) {
        const here = yield* explore(model, api, file, depth, 1);
        const shared = yield* explore(model, api, file, depth, 3);
        expect(found(shared), file).toEqual(found(here));
        expect(here.shares, file).toBe(0);
        expect(shared.shares, file).toBe(3);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "a rule the longest sequences break is broken with a story, whichever process found it",
  () =>
    Effect.gen(function* () {
      // Five climbs reach the top: only a sequence of five, the longest here, gets there.
      const shared = yield* explore(Ladder, LadderApi, "Ladder", 5, 3);
      expect(shared.rules[0]?.broken).toHaveLength(5);
      // Four commands on a rope break its rule, at the longest of four.
      const ropes = yield* explore(Ropes, RopesApi, "Rope", 4, 3);
      expect(ropes.rules[0]?.broken).toHaveLength(4);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "where no process can be started, the search runs here",
  () =>
    Effect.gen(function* () {
      const source = new URL("./fixtures/Ladder.model.ts", import.meta.url);
      const report = yield* Explore.report(Ladder, {
        source,
        apis: [LadderApi],
        depth: 5,
        // No such file: each process stops before it has run anything.
        workers: { count: 3, apis: [new URL("./fixtures/Nowhere.model.ts", import.meta.url)] },
      });
      expect(report.rules[0]?.broken).toHaveLength(5);
      expect(report.shares).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);
