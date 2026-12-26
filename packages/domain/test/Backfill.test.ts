import * as Backfill from "@alchemy.run/domain/Backfill";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

it.effect("a long backfill only polls unfinished runs and reports every target in order", () =>
  Effect.gen(function* () {
    const targets = ["view:A", "view:B", "view:C"];
    const reads: string[] = [];
    let progress: ReadonlyArray<Backfill.Progress> = [];
    for (let check = 0; check < 3; check++) {
      progress = yield* Backfill.pollProgress(targets, progress, (target) =>
        Effect.sync((): Backfill.Progress => {
          reads.push(target);
          return {
            target,
            phase: target === "view:B" && check < 2 ? "ready" : "complete",
            subtrees: 1,
            done: 1,
            instances: 10,
            passes: check + 1,
            refused: 0,
          };
        }),
      );
    }
    expect(reads).toEqual([...targets, "view:B", "view:B"]);
    expect(progress.map((run) => run.target)).toEqual(targets);
    expect(progress.map((run) => run.passes)).toEqual([1, 3, 1]);
    expect(progress.every((run) => run.phase === "complete")).toBe(true);
  }),
);
