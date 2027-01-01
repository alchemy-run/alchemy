import * as Backfill from "@alchemy.run/domain/Backfill";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { type Faults, noFaults, Sim } from "./Backfill.sim.ts";

const TARGET = "view:V#1";

/**
 * Check what a finished simulation must hold:
 * - every key received exactly the events routed to it, once each, in seq order per source;
 * - what a key applied while backfilling is in timestamp order, `(at, stream, seq)`;
 * - every source routes the target live again, and no backfill state is left behind;
 * - the root reports the target complete.
 */
const verify = Effect.fn(function* (sim: Sim) {
  const expected = new Map<string, Array<string>>();
  for (const source of sim.sources.values()) {
    const stream = `${source.ref.source}/${source.ref.id}`;
    for (const event of source.events) {
      for (const target of sim.targets) {
        for (const key of event.keys.map((k) => sim.keyOf(target, k))) {
          const list = expected.get(key) ?? [];
          list.push(`${stream}#${event.seq}`);
          expected.set(key, list);
        }
      }
    }
  }
  for (const [key, events] of expected) {
    const applied = sim.keys.get(key)?.applied ?? [];
    const ids = applied.map(({ delivery }) => `${delivery.source}#${delivery.seq}`);
    // Exactly once each.
    expect([...ids].sort()).toEqual([...events].sort());
    // In seq order per source.
    const last = new Map<string, number>();
    for (const { delivery } of applied) {
      expect(delivery.seq).toBeGreaterThan(last.get(delivery.source) ?? 0);
      last.set(delivery.source, delivery.seq);
    }
    // Everything the merge pulled is applied in timestamp order. Live deliveries
    // keep their source's order, but may arrive after a later one was applied.
    // A row whose source gave an earlier one a later time takes that time.
    const high = new Map<string, number>();
    const backfilled = applied
      .filter(({ backfilling }) => backfilling)
      .map(({ delivery }) => {
        const at = Math.max(delivery.envelope.at, high.get(delivery.source) ?? 0);
        high.set(delivery.source, at);
        return { delivery, at };
      })
      .filter(({ delivery }) => delivery.history);
    const order = ({ delivery: d, at }: (typeof backfilled)[number]) =>
      [String(at).padStart(15, "0"), d.source, String(d.seq).padStart(12, "0")].join(":");
    expect(backfilled.map(order)).toEqual([...backfilled.map(order)].sort());
  }
  for (const source of sim.sources.values()) {
    for (const target of sim.targets.filter((t) => sim.feeds(source.ref.source, t))) {
      expect(
        (source.object.data.get("routed") as Record<string, number> | undefined)?.[target],
      ).toBe(source.version);
    }
    expect(
      // A source keeps where its reader started (`bf:from:`), for a reader that asks again.
      [...source.object.data.keys()].filter(
        (key) => key.startsWith("bf:") && !key.startsWith("bf:q-") && !key.startsWith("bf:from:"),
      ),
    ).toEqual([]);
  }
  for (const key of sim.keys.values()) {
    expect(
      [...key.object.data.keys()].filter(
        (row) => row.startsWith("bf:") && !row.startsWith("bf:done:"),
      ),
    ).toEqual([]);
  }
  for (const target of sim.targets) expect((yield* sim.status()).complete).toContain(target);
});

/** Commit `count` events on `sources` instances, each routed to one of `keys` keys. */
const history = (sim: Sim, sources: number, count: number, keys: number, prefix = "s") =>
  Array.from({ length: count }, (_, i) => () => {
    sim.now += 1;
    return sim.commit(`A/${prefix}${i % sources}`, [`k${(i * 7) % keys}`]);
  });

const scenario = (
  name: string,
  run: (sim: Sim) => Effect.Effect<void>,
  options: {
    readonly faults?: Faults;
    readonly seeds?: number;
    /** More consumers deployed at the same time. */
    readonly others?: ReadonlyArray<string>;
  } = {},
) =>
  it.effect(
    name,
    () =>
      Effect.forEach(
        Array.from({ length: options.seeds ?? 20 }, (_, seed) => seed + 1),
        (seed) =>
          Effect.gen(function* () {
            const sim = new Sim(
              seed,
              TARGET,
              options.faults ?? noFaults,
              undefined,
              options.others,
            );
            yield* run(sim);
            yield* verify(sim);
          }).pipe(Effect.annotateLogs({ seed })),
        { discard: true },
      ),
    { tags: ["unit", "local"] },
  );

/** History recorded before the consumer existed, then a deploy, then the backfill. */
const backfill = Effect.fn(function* (sim: Sim, sources: number, events: number, keys: number) {
  for (const commit of history(sim, sources, events, keys)) yield* commit();
  yield* sim.deploy();
  yield* sim.run();
});

describe("Domain backfill (simulated)", { tags: ["unit", "local"] }, () => {
  scenario("a consumer with no history completes", (sim) =>
    Effect.gen(function* () {
      yield* sim.deploy();
      yield* sim.run();
    }),
  );

  scenario("one source, one key", (sim) => backfill(sim, 1, 12, 1));

  scenario("many sources and keys, applied in timestamp order", (sim) => backfill(sim, 9, 60, 5));

  scenario("a hot key fed by every source", (sim) => backfill(sim, 25, 80, 1));

  scenario("leaves that fill split, and a run reaches the instances they moved", (sim) =>
    Effect.gen(function* () {
      yield* backfill(sim, 60, 120, 4);
      // 60 instances over 16 leaves of 3: leaves split into deeper children.
      const splits = [...sim.nodes.entries()].filter(([, node]) => node.object.data.get("split"));
      expect(splits.length).toBeGreaterThan(0);
      expect(
        Math.max(...[...sim.nodes.keys()].map((path) => path.slice(path.indexOf(":") + 1).length)),
      ).toBeGreaterThan(1);
    }),
  );

  scenario(
    "an instance that lists itself in a new leaf while a run lists the directory is caught up",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 3, 9, 2)) yield* commit();
        const linked = new Set(sim.nodes.keys());
        let interjected = false;
        // While a run lists a node, an instance lists itself in a leaf that isn't linked yet.
        sim.interject = (path) => {
          if (interjected || path === "") return Effect.void;
          interjected = true;
          for (let i = 0; ; i++) {
            const leaf = Backfill.leafOf({ source: "A", id: `n${i}` }, sim.limits.depth);
            if (!linked.has(leaf)) {
              sim.now += 1;
              return sim.commit(`A/n${i}`, ["k0"]);
            }
          }
        };
        yield* sim.deploy();
        yield* sim.run();
        expect(interjected).toBe(true);
      }),
  );

  // An instance lists itself in the directory after its first commit returns. A consumer
  // deployed in between can run its whole sweep without finding it.
  scenario(
    "an instance committed but not yet listed when a run lists the directory is caught up once it lists itself",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 4, 12, 3)) yield* commit();
        sim.holdListing = true;
        sim.now += 1;
        yield* sim.commit("A/gap", ["k0"]);
        yield* sim.deploy();
        // The run finishes without it: its leaf holds no instance of it.
        yield* sim.run();
        expect([...sim.nodes.values()].some((node) => node.object.data.has("i:A:gap"))).toBe(false);
        // It lists itself, and asks for a reader though nothing commits on it again.
        yield* sim.list("A/gap");
        yield* sim.run();
      }),
  );

  scenario(
    "an instance committed but not yet listed is caught up by the next commit, before it lists itself",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 4, 12, 3)) yield* commit();
        sim.holdListing = true;
        sim.now += 1;
        yield* sim.commit("A/gap", ["k0"]);
        yield* sim.deploy();
        yield* sim.run([
          () => {
            sim.now += 1;
            return sim.commit("A/gap", ["k1"]);
          },
        ]);
        yield* sim.list("A/gap");
        yield* sim.run();
      }),
  );

  scenario(
    "an instance that lists itself while a run lists the directory is caught up, with faults",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 4, 12, 3)) yield* commit();
        sim.holdListing = true;
        for (let i = 0; i < 4; i++) {
          sim.now += 1;
          yield* sim.commit(`A/gap${i}`, [`k${i % 3}`]);
        }
        yield* sim.deploy();
        yield* sim.run(Array.from({ length: 4 }, (_, i) => () => sim.list(`A/gap${i}`)));
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 30 },
  );

  // A rewrite removes events and leaves the version, so a log may end before it, or be empty.
  for (const [removed, seqs] of [
    ["its last events", [3, 4]],
    ["events in the middle", [2, 3]],
    ["every event", [1, 2, 3, 4]],
  ] as const) {
    for (const singleSource of [false, true]) {
      const reader = singleSource ? "a consumer keyed by its source" : "a consumer";
      scenario(`${reader} catches up on an instance a rewrite removed ${removed} from`, (sim) =>
        Effect.gen(function* () {
          sim.singleSource = singleSource;
          const commit = (i: number) => {
            sim.now += 1;
            return sim.commit(`A/s${i % 3}`, [singleSource ? `s${i % 3}` : `k${i % 2}`]);
          };
          for (let i = 0; i < 12; i++) yield* commit(i);
          yield* sim.remove("A/s0", seqs);
          yield* sim.deploy();
          yield* sim.run([], { maxSteps: 5_000 });
          // It goes on live from the version, past what the rewrite removed.
          yield* commit(0);
          yield* sim.run([], { maxSteps: 5_000 });
        }),
      );
    }
  }

  /** Commit `count` events, each to the key named after its instance: a view keyed by its source. */
  const own = (sim: Sim, sources: number, count: number, prefix = "s") =>
    Array.from({ length: count }, (_, i) => () => {
      sim.now += 1;
      return sim.commit(`A/${prefix}${i % sources}`, [`${prefix}${i % sources}`]);
    });

  scenario("keyed by its source: each key takes its history as soon as its source has it", (sim) =>
    Effect.gen(function* () {
      sim.singleSource = true;
      for (const commit of own(sim, 8, 60)) yield* commit();
      yield* sim.deploy();
      yield* sim.run();
    }),
  );

  scenario("keyed by its source, with commits during the backfill and new instances", (sim) =>
    Effect.gen(function* () {
      sim.singleSource = true;
      for (const commit of own(sim, 6, 40)) yield* commit();
      yield* sim.deploy();
      yield* sim.run([...own(sim, 6, 20), ...own(sim, 3, 9, "new")]);
    }),
  );

  scenario("keyed by its source, with instances still on older code", (sim) =>
    Effect.gen(function* () {
      sim.singleSource = true;
      for (let i = 0; i < 24; i++) {
        sim.now += 1;
        yield* sim.commit(`A/s${i % 6}`, [`s${i % 6}`], i % 3 === 0 ? sim.now + 120_000 : 0);
      }
      yield* sim.deploy({ running: true });
      const traffic = Array.from({ length: 12 }, (_, i) => () => {
        sim.now += 10_000;
        return sim.commit(`A/s${i % 2}`, [`s${i % 2}`]);
      });
      yield* sim.run(traffic);
    }),
  );

  scenario(
    "keyed by its source: an instance created on older code after the run starts its key on the deployed code",
    (sim) =>
      Effect.gen(function* () {
        sim.singleSource = true;
        for (const commit of own(sim, 4, 16)) yield* commit();
        yield* sim.deploy();
        yield* sim.run();
        // A host still on the code from before the deploy creates an instance the run never listed.
        sim.now += 1;
        yield* sim.commit("A/late", ["late"], sim.now + 60_000);
        sim.now += 1;
        yield* sim.commit("A/late", ["late"]);
        yield* sim.run([
          () => {
            sim.now += 61_000;
            return sim.commit("A/late", ["late"]);
          },
        ]);
      }),
  );

  scenario(
    "keyed by its source, with faults",
    (sim) =>
      Effect.gen(function* () {
        sim.singleSource = true;
        for (const commit of own(sim, 8, 60)) yield* commit();
        yield* sim.deploy();
        yield* sim.run(own(sim, 8, 16));
      }),
    { faults: { callBefore: 0.08, callAfter: 0.08, crash: 0.08 }, seeds: 60 },
  );

  scenario("a run walks only the subtrees of the sources the consumer reads", (sim) =>
    Effect.gen(function* () {
      sim.sourcesOf = () => ["A"];
      // Instances of a source the consumer doesn't read: listed in their own subtree.
      for (let i = 0; i < 12; i++) {
        sim.now += 1;
        yield* sim.commit(`B/b${i}`, []);
      }
      for (const commit of history(sim, 6, 30, 3)) yield* commit();
      yield* sim.deploy();
      yield* sim.run();
      for (const source of sim.sources.values())
        if (source.ref.source === "B") expect(source.object.stats.requests).toBe(0);
      expect([...sim.nodes.keys()].some((path) => path.startsWith("B:"))).toBe(true);
    }),
  );

  scenario("an event routed to several keys", (sim) =>
    Effect.gen(function* () {
      for (let i = 0; i < 30; i++) {
        sim.now += 1;
        yield* sim.commit(`A/s${i % 4}`, [`k${i % 3}`, `k${(i + 1) % 3}`]);
      }
      yield* sim.deploy();
      yield* sim.run();
    }),
  );

  scenario("commits during the backfill: to scanned sources, new keys, and new instances", (sim) =>
    Effect.gen(function* () {
      for (const commit of history(sim, 6, 40, 4)) yield* commit();
      yield* sim.deploy();
      yield* sim.run([...history(sim, 6, 20, 6, "s"), ...history(sim, 3, 9, 4, "new")]);
    }),
  );

  scenario("instances still on older code catch up once they run the deployed code", (sim) =>
    Effect.gen(function* () {
      for (let i = 0; i < 20; i++) {
        sim.now += 1;
        // Every third instance keeps running code without the target for a while.
        yield* sim.commit(`A/s${i % 6}`, [`k${i % 3}`], i % 3 === 0 ? sim.now + 120_000 : 0);
      }
      yield* sim.deploy();
      yield* sim.run();
    }),
  );

  scenario("a run reports its progress: every subtree and instance, once it is complete", (sim) =>
    Effect.gen(function* () {
      yield* backfill(sim, 9, 60, 5);
      const progress = yield* sim.run_(TARGET).role.progress(TARGET);
      expect(progress.phase).toBe("complete");
      expect(progress.subtrees).toBeGreaterThan(0);
      expect(progress.done).toBe(progress.subtrees);
      // Two passes for a consumer with many sources: each instance's scanner, in the last.
      expect(progress.instances).toBeGreaterThanOrEqual(9);
      expect(progress.passes).toBeGreaterThanOrEqual(1);
    }),
  );

  scenario(
    "a run started again with another plan answers so, and keeps the plan it started with",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 5, 20, 3)) yield* commit();
        yield* sim.deploy();
        const other = { ...sim.planOf(TARGET), sources: ["A", "B"] };
        const begun = yield* sim.run_(TARGET).role.begin(TARGET, other);
        expect(begun.status).toBe("changed");
        if (begun.status === "changed") expect(begun.started).toEqual(sim.planOf(TARGET));
        yield* sim.run();
        // Once complete, the same plan finds it complete, and another still answers so.
        expect((yield* sim.run_(TARGET).role.begin(TARGET, sim.planOf(TARGET))).status).toBe(
          "complete",
        );
        expect((yield* sim.run_(TARGET).role.begin(TARGET, other)).status).toBe("changed");
      }),
  );

  scenario("a run started again, from several places, runs once", (sim) =>
    Effect.gen(function* () {
      for (const commit of history(sim, 5, 20, 3)) yield* commit();
      yield* sim.deploy();
      yield* sim.retry(sim.net.run.begin(TARGET, sim.planOf(TARGET)));
      yield* sim.run();
      yield* sim.retry(sim.net.run.begin(TARGET, sim.planOf(TARGET)));
      yield* sim.run();
    }),
  );

  scenario(
    "calls that fail in transit, before or after they run",
    (sim) => backfill(sim, 8, 50, 4),
    { faults: { callBefore: 0.1, callAfter: 0.1, crash: 0 } },
  );

  scenario("objects that crash before committing a step", (sim) => backfill(sim, 8, 50, 4), {
    faults: { callBefore: 0, callAfter: 0, crash: 0.1 },
  });

  scenario(
    "every fault at once, with commits during the backfill",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 7, 40, 4)) yield* commit();
        yield* sim.deploy();
        yield* sim.run([...history(sim, 7, 25, 5), ...history(sim, 3, 10, 4, "new")]);
      }),
    { faults: { callBefore: 0.08, callAfter: 0.08, crash: 0.08 }, seeds: 40 },
  );

  scenario(
    "an instance created on older code after the backfill completed is caught up by its leaf",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 4, 16, 3)) yield* commit();
        yield* sim.deploy();
        yield* sim.run();
        // A host still on the code from before the deploy creates an instance, then
        // moves to the deployed code; its history reaches keys that already finished.
        sim.now += 1;
        yield* sim.commit("A/late", ["k0"], sim.now + 60_000);
        sim.now += 1;
        yield* sim.commit("A/late", ["k1"]);
        yield* sim.run([
          () => {
            sim.now += 61_000;
            return sim.commit("A/late", ["k0"]);
          },
        ]);
      }),
  );

  scenario(
    "older code and faults together",
    (sim) =>
      Effect.gen(function* () {
        for (let i = 0; i < 30; i++) {
          sim.now += 1;
          yield* sim.commit(`A/s${i % 6}`, [`k${i % 4}`], i % 4 === 0 ? sim.now + 90_000 : 0);
        }
        yield* sim.deploy();
        yield* sim.run(history(sim, 6, 12, 5));
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 30 },
  );

  scenario(
    "stress: every fault, many seeds",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 10, 50, 6)) yield* commit();
        yield* sim.deploy();
        yield* sim.run([...history(sim, 10, 20, 8), ...history(sim, 4, 8, 6, "new")]);
      }),
    { faults: { callBefore: 0.1, callAfter: 0.1, crash: 0.1 }, seeds: 300 },
  );

  scenario(
    "consumer keys still on older code refuse messages until they run the deployed code",
    (sim) =>
      Effect.gen(function* () {
        for (let k = 0; k < 4; k++) if (k % 2 === 0) sim.staleKeys.set(`k${k}`, sim.now + 200_000);
        for (const commit of history(sim, 6, 30, 4)) yield* commit();
        yield* sim.deploy();
        yield* sim.run(history(sim, 6, 10, 4));
      }),
  );

  scenario(
    "stale keys, stale sources and faults together",
    (sim) =>
      Effect.gen(function* () {
        sim.staleKeys.set("k1", sim.now + 150_000);
        for (let i = 0; i < 30; i++) {
          sim.now += 1;
          yield* sim.commit(`A/s${i % 5}`, [`k${i % 4}`], i % 5 === 0 ? sim.now + 90_000 : 0);
        }
        yield* sim.deploy();
        yield* sim.run(history(sim, 5, 10, 4));
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 40 },
  );

  scenario("instances busy at the deploy stay on older code while calls keep coming", (sim) =>
    Effect.gen(function* () {
      for (const commit of history(sim, 6, 30, 3)) yield* commit();
      yield* sim.deploy({ running: true });
      // Clients keep writing to two instances every 10 seconds for a few minutes:
      // they stay on older code all that time, then catch up.
      const traffic = Array.from({ length: 24 }, (_, i) => () => {
        sim.now += 10_000;
        return sim.commit(`A/s${i % 2}`, [`k${i % 3}`]);
      });
      yield* sim.run(traffic);
    }),
  );

  scenario(
    "busy instances, busy stale keys and faults together",
    (sim) =>
      Effect.gen(function* () {
        sim.staleKeys.set("k0", sim.now + 40_000);
        for (const commit of history(sim, 6, 30, 3)) yield* commit();
        yield* sim.deploy({ running: true });
        const traffic = Array.from({ length: 12 }, (_, i) => () => {
          sim.now += 10_000;
          return sim.commit(`A/s${i % 3}`, [`k${i % 3}`]);
        });
        yield* sim.run(traffic);
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 40 },
  );

  scenario(
    "two consumers deployed together share the directory, with nodes linking mid-sweep",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of history(sim, 4, 16, 3)) yield* commit();
        yield* sim.deploy();
        // New instances list themselves (and link new directory nodes) while both sweeps run.
        yield* sim.run([...history(sim, 8, 16, 3, "new"), ...history(sim, 4, 8, 2)]);
      }),
    { others: ["view:W#1", "view:X#1"], seeds: 40 },
  );

  /** Commits whose clock steps back: a source's times don't rise with its seqs. */
  const unordered = (sim: Sim, sources: number, count: number, keys: number) =>
    Array.from({ length: count }, (_, i) => () => {
      sim.now += i % 3 === 2 ? -45 : 30;
      return sim.commit(`A/s${i % sources}`, [`k${(i * 7) % keys}`]);
    });

  scenario("a source whose times go back is applied in seq order", (sim) =>
    Effect.gen(function* () {
      for (const commit of unordered(sim, 4, 60, 2)) yield* commit();
      yield* sim.deploy();
      yield* sim.run();
    }),
  );

  scenario(
    "sources whose times go back, with commits during the run and faults",
    (sim) =>
      Effect.gen(function* () {
        for (const commit of unordered(sim, 4, 60, 2)) yield* commit();
        yield* sim.deploy();
        yield* sim.run(unordered(sim, 4, 32, 2));
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 60 },
  );

  scenario(
    "keyed by its source, with times that go back, commits during the backfill and faults",
    (sim) =>
      Effect.gen(function* () {
        sim.singleSource = true;
        const commits = (count: number) =>
          Array.from({ length: count }, (_, i) => () => {
            sim.now += i % 3 === 2 ? -45 : 30;
            return sim.commit(`A/s${i % 4}`, [`s${i % 4}`]);
          });
        for (const commit of commits(80)) yield* commit();
        yield* sim.deploy();
        yield* sim.run(commits(40));
      }),
    { faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 }, seeds: 300 },
  );

  scenario("two consumers with faults", (sim) => backfill(sim, 6, 30, 3), {
    others: ["view:W#1"],
    faults: { callBefore: 0.05, callAfter: 0.05, crash: 0.05 },
    seeds: 60,
  });
});

describe("a key's intake", { tags: ["unit"] }, () => {
  const at = (source: string, seq: number, prev?: number) =>
    ({
      target: { kind: "projection", name: "P" },
      key: "k",
      source,
      seq,
      ...(prev === undefined ? {} : { prev }),
    }) as Parameters<typeof Backfill.firstGap>[1][number];

  it("takes repeats as repeats, rows without `prev` by seq, and refuses the first row past a gap", () => {
    // A repeat, then the next row, then one with no `prev`: nothing refused.
    expect(Backfill.firstGap({ a: 2 }, [at("a", 2, 1), at("a", 3, 2), at("a", 5)], 0)).toBe(
      undefined,
    );
    // Rows taken in order move the cursor: the third follows the second.
    expect(Backfill.firstGap({}, [at("a", 1), at("a", 2, 1), at("a", 3, 2)], 0)).toBe(undefined);
    // It follows 2, and the key has 1: refused, with what the key has.
    expect(Backfill.firstGap({ a: 1, b: 9 }, [at("b", 10, 9), at("a", 3, 2)], 0)).toEqual({
      delivery: at("a", 3, 2),
      cursor: 1,
    });
    // Another generation's rows are left out.
    expect(Backfill.firstGap({}, [at("a", 3, 2)], 1)).toBe(undefined);
  });
});
