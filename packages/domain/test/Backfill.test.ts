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

it.effect("a consumer the code doesn't host is asked for again after a rest, the others once", () =>
  Effect.gen(function* () {
    const log: string[] = [];
    const missing = yield* Backfill.awaitHosted(["view:A", "view:B"], {
      asks: 6,
      missing: (asked, ask) =>
        Effect.sync(() => {
          log.push(`ask ${asked.join()}`);
          return ask < 2 ? asked.filter((target) => target === "view:B") : [];
        }),
      rest: () => Effect.sync(() => void log.push("rest")),
    });
    expect(missing).toEqual([]);
    expect(log).toEqual(["ask view:A,view:B", "rest", "ask view:B", "rest", "ask view:B"]);
  }),
);

it.effect("a consumer the code never hosts is given up after the last ask, and reported", () =>
  Effect.gen(function* () {
    const log: string[] = [];
    const missing = yield* Backfill.awaitHosted(["view:A", "view:B"], {
      asks: 3,
      missing: () => Effect.sync(() => (log.push("ask"), ["view:B"])),
      rest: () => Effect.sync(() => void log.push("rest")),
    });
    expect(missing).toEqual(["view:B"]);
    expect(log).toEqual(["ask", "rest", "ask", "rest", "ask"]);
  }),
);
