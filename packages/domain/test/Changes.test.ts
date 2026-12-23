import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  BringForwardLive,
  Burgled,
  BurgledApi,
  Strongroom,
  StrongroomApi,
} from "./fixtures/Strongroom.model.ts";
import { Forgetting, ForgettingApi } from "./fixtures/Vault.model.ts";

// A rewrite and a compaction change what an instance recorded. A model's report says of
// each whether it keeps the rules of its aggregate: proved with them, run in the search and
// found to break nothing, or the last step of a sequence that breaks one.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

it.effect(
  "a model's report says of each rewrite and compaction whether it keeps its aggregate's rules",
  () =>
    Effect.gen(function* () {
      // A rewrite that changes only who a coffer belongs to: every rule of a coffer is
      // proved, and a rule is proved only where everything that writes keeps it.
      const forgetting = yield* Verify.report(Forgetting, {
        source: fixture("Vault.model.ts"),
        apis: [ForgettingApi],
        exact: true,
      });
      expect(forgetting.changes).toEqual([
        {
          name: "ForgetOwner",
          kind: "rewrite",
          of: "Coffer",
          standing: "proved",
          breaks: [],
          unproved: [],
        },
      ]);
      expect(Verify.render(forgetting)).toContain(
        "What changes what was recorded\n  ✓ ForgetOwner, a rewrite of Coffer: keeps every rule of Coffer, whatever an instance recorded",
      );

      // Two rewrites and a roll-up, each run on every coffer a search reaches. Nothing
      // breaks, and nothing is proved of a coffer's whole numbers as they are declared.
      const strongroom = yield* Verify.report(Strongroom, {
        source: fixture("Strongroom.model.ts"),
        apis: [StrongroomApi],
        strict: true,
      });
      expect(
        strongroom.changes.map((change) => [change.name, change.kind, change.standing]),
      ).toEqual([
        ["ForgetOwner", "rewrite", "checked"],
        ["DeleteCoffer", "rewrite", "checked"],
        ["BringForward", "compaction", "checked"],
      ]);
      expect(strongroom.changes[0]!.unproved).toEqual([
        "Coffer.NeverOverdrawn",
        "Coffer.CountsItsDeposits",
      ]);
      // Told not to run them, it says they were not run.
      const unrun = yield* Verify.report(Strongroom, {
        source: fixture("Strongroom.model.ts"),
        apis: [StrongroomApi],
        rewrites: false,
      });
      expect(unrun.changes.map((change) => change.standing)).toEqual([
        "not run",
        "not run",
        "not run",
      ]);

      // Deposits taken away after a withdrawal drew on them leave a coffer overdrawn.
      const burgled = yield* Verify.report(Burgled, {
        source: fixture("Strongroom.model.ts"),
        apis: [BurgledApi],
      });
      expect(burgled.changes).toEqual([
        {
          name: "DropDeposits",
          kind: "rewrite",
          of: "Coffer",
          standing: "broken",
          breaks: ["Coffer.NeverOverdrawn"],
          unproved: [],
        },
      ]);
      expect(Verify.verified(burgled)).toBe(false);
      expect(Verify.render(burgled)).toContain(
        "  ✗ DropDeposits, a rewrite of Coffer: breaks Coffer.NeverOverdrawn: see the commands above",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "each rewrite and compaction is put into real runs of the model, and says what it leaves",
  () =>
    Effect.gen(function* () {
      // Two rewrites and a roll-up that keep what they promise: put into every place of
      // runs of the real strongroom, none is refused, none changes what an instance holds,
      // and a rewrite leaves a compacted coffer as it leaves one that kept its events.
      const strongroom = yield* Verify.report(Strongroom, {
        source: fixture("Strongroom.model.ts"),
        apis: [StrongroomApi],
        real: { layer: BringForwardLive, walks: { count: 0 } },
      });
      expect(strongroom.histories!.runs).toBeGreaterThan(20);
      expect(strongroom.histories!.broke).toEqual([]);
      expect(
        strongroom.histories!.held.filter((one) => one.runs > 0).map((one) => one.name),
      ).toEqual(expect.arrayContaining(["BringForward", "ForgetOwner", "DeleteCoffer"]));
      expect(Verify.render(strongroom)).toMatch(
        /Put each rewrite and compaction into the real model, \d+ runs: each did what it promises/,
      );
      // Without the roll-up's Layer the real model runs nothing, and that is said: nothing
      // is passed for having not been run.
      const bare = yield* Verify.report(Strongroom, {
        source: fixture("Strongroom.model.ts"),
        apis: [StrongroomApi],
        real: { walks: { count: 0 } },
      });
      expect(
        bare.undone.filter((line) => line.includes("ran no sequence to its end")),
      ).toHaveLength(1);

      // Deposits taken away after a withdrawal drew on them: the real coffer refuses the
      // rewrite, since it would be left overdrawn, and the run that shows it is written out.
      const burgled = yield* Verify.report(Burgled, {
        source: fixture("Strongroom.model.ts"),
        apis: [BurgledApi],
        real: { walks: { count: 0 } },
      });
      const dropped = burgled.histories!.broke.find((one) => one.name === "DropDeposits")!;
      expect(dropped.shown).toContain("breaking its invariant 'NeverOverdrawn'");
      expect(dropped.script).toContain('Story.rewrite(Coffer.ref("');
      expect(burgled.undone.join("\n")).toContain("DropDeposits, a rewrite, on the real model");
      // And told to put none in, it puts none in.
      const none = yield* Verify.report(Burgled, {
        source: fixture("Strongroom.model.ts"),
        apis: [BurgledApi],
        real: { walks: { count: 0 }, histories: { count: 0 } },
      });
      expect(none.histories).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);
