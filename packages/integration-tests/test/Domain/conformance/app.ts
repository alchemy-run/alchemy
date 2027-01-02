/**
 * The HTTP routes of the Domain conformance suite, served by each
 * platform's front over the conformance model. Every route is a GET that
 * answers JSON.
 *
 * - `/increment/:id?by=n` sends `Increment`; `{ accepted: total }` or `{ rejected: tag }`;
 *   `&command=c` sends it under the command id `c`
 * - `/again/:id?by=n` sends `Increment` twice under one command id
 * - `/receipt/:id?by=n&command=c` reads the receipt of `Increment` under the command id `c`
 *   without sending it; `{ accepted: total, version, events }`, `{ receipt: null }` or
 *   `{ rejected: "CommandIdReused" }`
 * - `/give/:from?to=id&by=n&id=commandId` sends `Give`, decided across both counters;
 * - `/give-own/:from?to=id&by=n` sends `GiveOwn` as `from`, with no session: the sender
 *   provides whose counter it is;
 *   `{ accepted: total, commits }` or `{ rejected: tag }`
 * - `/counter/:id`, `/echo/:id`, `/total/:id` read the counter, what the saga wrote, the view
 * - `/totals/:id?order=&take=&after=` lists a page of the view's entries
 * - `/hidden/:id?version=n` waits, server-side, until the view no client may read has folded `n` commits
 * - `/record/:id?by=n` sends `Increment`, waits for `TotalWriter.caughtUp`, then lists what it recorded
 * - `/drained/:run` lists the counters of a backlog run its key has handled
 * - `/tally/:id?by=n` sends `Increment` to a counter of the rebuild case, waits for the tallies
 *   to catch up, then lists its run's; `/generation` answers `TallyWriter`'s generation
 * - `/replay/:id` reads `CounterReplay`, the view the model's next version adds; 404 before it
 * - `/order-log/:run` lists `OrderLog`'s entries for an order run, `{ counter, at }` in seq order;
 *   `/ordered/:run` lists what `OrderWriter`, which the next version adds, handled; 404 before it
 * - `/place/:id`, `/release/:id`, `/hold/:id` place, release and read a hold
 * - `/trip/:id` sends `Trip`; `/stumble/:id` reads when `RetryTrip` ran for it, `{ attempts }`
 * - `/relay/:chain?hops=n` sends the first hop of a relay; `/hop/:id` reads a hop
 * - `/import/:id?n=&id=commandId&expected=&at=ms&step=&on=echo` imports `n` events adding 1
 *   into the counter (or the echo), the i-th committed at `ms + i * step` when `at` is given;
 *   `{ version }`, `{ rejected: tag, version }` or `{ rejected: tag, index }`
 * - `/times/:id` reads when the counter's first and latest events were committed
 * - `/write/:id?text=t` sends `Write` to a memo; `{ version }`
 * - `/redact/:id?word=w&id=rewriteId` runs the `Redact` rewrite on a memo and waits for what is
 *   built from it; `{ changed, lines, text }`: its state's lines and its view's text
 * - `/squash/:id` compacts a memo; `{ version, compacted, events, lines, text }`
 * - `/vault/:prefix` runs the Vault cases (`../vault/cases.ts`) under subjects that start
 *   with `prefix`, with keys kept on the model's host; what each case found
 * - `/api` serves {@link ConformanceApi}: calls over HTTP, live reads over WebSockets
 * - `/bench/:id?shape=&n=&consistency=&fresh=&lag=` times `n` commands sent one after
 *   another through {@link LatencyApi}, from inside the front: see `latency.ts`
 * - `/throughput/:id?shape=&n=&group=` imports `n` events into an instance of a bench
 *   shape (`latency-model.ts`); `{ version }`. `/count/:key?shape=` answers how many events
 *   the shape's target has for the key, the least where there are several: see `throughput.ts`
 * - `/lag/:id?n=&rate=` sends `n` `TickLagged` to an instance, `rate` a second, from inside
 *   the front; `/lag/:id?mode=burst&n=&version=` imports `n` at once onto an instance at `version`; `{ sendMs }`.
 *   `/lagged/:id?n=&budget=` waits until `LagMeter` has timed `n` of them, and answers
 *   `{ samples }`: the milliseconds from each commit to the meter. See `lag.ts`
 */
import * as Domain from "@alchemy.run/domain";
import type { ImportOutOfOrder, UnexpectedVersion } from "@alchemy.run/domain";
import * as Model from "@alchemy.run/domain/Model";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { runCases } from "../vault/cases.ts";
import {
  Chain,
  ChainSecond,
  ChainTicked,
  Four,
  FourA,
  FourB,
  FourC,
  FourD,
  FourTicked,
  Lagged,
  LaggedTicked,
  LagLog,
  Logged,
  LoggedLog,
  LoggedTicked,
  One,
  OneTicked,
  OneView,
  Shared,
  SharedByGroup,
  SharedTicked,
  Spread,
  SpreadTicked,
  SpreadView,
  spreadKeys,
} from "./latency-model.ts";
import {
  ConformanceApi,
  Counter,
  CounterTimes,
  CounterReplay,
  CounterTotal,
  Echo,
  Give,
  GiveOwn,
  Giving,
  GivingOwn,
  HiddenTotal,
  Hold,
  Hop,
  Incremented,
  Increment,
  LatencyApi,
  Memo,
  MemoForward,
  Owner,
  OwnerSessionLive,
  MemoText,
  Mirrored,
  Pass,
  PlaceHold,
  Recorded,
  Redact,
  ReleaseHold,
  Stumble,
  Drained,
  Ordered,
  OrderLog,
  Tallies,
  tallyKey,
  TicketLive,
  TotalWriter,
  Trip,
  Write,
} from "./model.ts";

/** The front's `fetch`, built once the model's services are provided. */

/** How long `/bench?lag=1` waits for a view to have a command. */
const LAG_BUDGET_MS = 60_000;
export const app = Effect.gen(function* () {
  const counters = yield* Counter;
  const echoes = yield* Echo;
  const totals = yield* CounterTotal;
  const times = yield* CounterTimes;
  const holds = yield* Hold;
  const memos = yield* Memo;
  const memoTexts = yield* MemoText;
  const hops = yield* Hop;
  const stumbles = yield* Stumble;
  const giving = yield* Giving;
  const givingOwn = yield* GivingOwn;
  const hidden = yield* HiddenTotal;
  const api = yield* ConformanceApi.pipe(
    Effect.provide(Layer.mergeAll(TicketLive, OwnerSessionLive)),
  );
  const recorded = yield* Recorded;
  const tallies = yield* Tallies;
  const drained = yield* Drained;
  const orderLogs = yield* OrderLog;
  const progress = yield* TotalWriter.Progress;
  const internals = yield* Model.Internals;
  const ones = yield* OneView;
  // The throughput benchmark's shapes: see `throughput.ts`.
  const shapes = {
    one: yield* One,
    four: yield* Four,
    chain: yield* Chain,
    shared: yield* Shared,
    spread: yield* Spread,
    logged: yield* Logged,
    lagged: yield* Lagged,
  };
  const fours = [yield* FourA, yield* FourB, yield* FourC, yield* FourD];
  const chainSeconds = yield* ChainSecond;
  const groups = yield* SharedByGroup;
  const spreads = yield* SpreadView;
  const logs = yield* LoggedLog;
  const lags = yield* LagLog;
  const vault = yield* Domain.Vault;
  // Only the model's next version has it.
  const replays = yield* Effect.serviceOption(CounterReplay);
  const ordered = yield* Effect.serviceOption(Ordered);
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://front");
    const [, action, raw] = url.pathname.split("/");
    const id = decodeURIComponent(raw ?? "");
    const by = Number(url.searchParams.get("by") ?? "1");
    const increment = (commandId?: string) =>
      counters.send(new Increment({ id, by }), commandId === undefined ? {} : { commandId }).pipe(
        Effect.map((receipt) => ({ accepted: receipt.reply.total, version: receipt.version })),
        Effect.catchTag(["TooBig", "CommandIdReused"], (rejection) =>
          Effect.succeed({ rejected: rejection._tag }),
        ),
      );
    switch (action) {
      case "api":
        return yield* api.fetch;
      case "throughput": {
        const n = Number(url.searchParams.get("n") ?? "1");
        const group = url.searchParams.get("group") ?? id;
        const events = <E>(make: () => E) => Array.from({ length: n }, make);
        const options = { commandId: `throughput:${id}`, expectedVersion: 0 };
        const imported: Effect.Effect<
          { readonly version: number },
          UnexpectedVersion | ImportOutOfOrder
        > = (() => {
          switch (url.searchParams.get("shape")) {
            case "four":
              return shapes.four.import(
                Four.ref(id),
                events(() => new FourTicked({})),
                options,
              );
            case "chain":
              return shapes.chain.import(
                Chain.ref(id),
                events(() => new ChainTicked({})),
                options,
              );
            case "shared":
              return shapes.shared.import(
                Shared.ref(id),
                events(() => new SharedTicked({ group })),
                options,
              );
            case "spread":
              return shapes.spread.import(
                Spread.ref(id),
                events(() => new SpreadTicked({})),
                options,
              );
            case "logged":
              return shapes.logged.import(
                Logged.ref(id),
                events(() => new LoggedTicked({})),
                options,
              );
            default:
              return shapes.one.import(
                One.ref(id),
                events(() => new OneTicked({})),
                options,
              );
          }
        })();
        const receipt = yield* imported.pipe(Effect.orDie);
        return yield* HttpServerResponse.json({ version: receipt.version });
      }
      case "lag": {
        // One lane of load on one instance, sent from inside the front.
        const n = Number(url.searchParams.get("n") ?? "10");
        const started = yield* Clock.currentTimeMillis;
        if (url.searchParams.get("mode") === "burst") {
          yield* shapes.lagged
            .import(
              Lagged.ref(id),
              Array.from({ length: n }, () => new LaggedTicked({})),
              {
                commandId: `lag:${id}`,
                // Past the instance's warm-up event.
                expectedVersion: Number(url.searchParams.get("version") ?? "0"),
              },
            )
            .pipe(Effect.orDie);
        } else {
          const bench = yield* LatencyApi.clientInProcess.pipe(
            Effect.provideService(Model.Internals, internals),
          );
          // On a fixed schedule from the start: a command that runs late
          // doesn't push the ones after it back.
          const interval = 1000 / Number(url.searchParams.get("rate") ?? "10");
          for (let k = 0; k < n; k++) {
            const wait = started + k * interval - (yield* Clock.currentTimeMillis);
            if (wait > 0) yield* Effect.sleep(wait);
            yield* bench.TickLagged({ id }, { consistency: "eventual" }).pipe(Effect.orDie);
          }
        }
        return yield* HttpServerResponse.json({
          sendMs: (yield* Clock.currentTimeMillis) - started,
        });
      }
      case "lagged": {
        // Wait until `LagMeter` has timed `n` of the instance's ticks.
        const n = Number(url.searchParams.get("n") ?? "1");
        const budget = Number(url.searchParams.get("budget") ?? "60") * 1000;
        const started = yield* Clock.currentTimeMillis;
        const read = Effect.gen(function* () {
          const samples: Array<number> = [];
          let after: number | undefined;
          while (true) {
            const page = yield* lags.list(Lagged.ref(id), { take: 1000, after });
            for (const entry of page.entries) samples.push(entry.event.ms);
            if (page.cursor === null) return samples;
            after = page.cursor;
          }
        });
        let samples = yield* read;
        // A pause between reads: a loop of reads with none starves workerd's
        // timers (cloudflare/workerd#9052).
        while (samples.length < n && (yield* Clock.currentTimeMillis) - started < budget) {
          yield* Effect.sleep("250 millis");
          samples = yield* read;
        }
        return yield* HttpServerResponse.json({ samples });
      }
      case "count": {
        const counted = (read: Effect.Effect<Option.Option<{ readonly count: number }>, unknown>) =>
          read.pipe(
            Effect.orDie,
            Effect.map((state) => Option.getOrElse(state, () => ({ count: 0 })).count),
          );
        const least = (counts: ReadonlyArray<number>) => Math.min(...counts);
        const count: number = yield* (() => {
          switch (url.searchParams.get("shape")) {
            case "four":
              return Effect.map(
                Effect.forEach(fours, (view) => counted(view.get(Four.ref(id)))),
                least,
              );
            case "chain":
              return counted(chainSeconds.get(Chain.ref(id)));
            case "shared":
              return counted(groups.get(id));
            case "spread":
              return Effect.map(
                Effect.forEach(spreadKeys(id), (key) => counted(spreads.get(key))),
                least,
              );
            case "logged":
              return Effect.map(
                logs.list(Logged.ref(id), { order: "desc", take: 1 }),
                (page) => page.entries[0]?.envelope.seq ?? 0,
              );
            default:
              return counted(ones.get(One.ref(id)));
          }
        })();
        return yield* HttpServerResponse.json({ count });
      }
      case "bench": {
        const shape = url.searchParams.get("shape") ?? "one";
        const n = Number(url.searchParams.get("n") ?? "10");
        const fresh = url.searchParams.get("fresh") === "1";
        const lag = url.searchParams.get("lag") === "1";
        const consistency =
          url.searchParams.get("consistency") === "eventual" ? "eventual" : "strong";
        const bench = yield* LatencyApi.clientInProcess.pipe(
          Effect.provideService(Model.Internals, internals),
        );
        const options = { consistency } as const;
        const version = <E>(sent: Effect.Effect<{ readonly version: number }, E>) =>
          sent.pipe(
            Effect.map((receipt) => receipt.version),
            Effect.orDie,
          );
        const send = (key: string): Effect.Effect<number> => {
          switch (shape) {
            case "bare":
              return version(bench.TickBare({ id: key }, options));
            case "four":
              return version(bench.TickFour({ id: key }, options));
            case "chain":
              return version(bench.TickChain({ id: key }, options));
            case "shared":
              return version(bench.TickShared({ id: key, group: id }, options));
            case "counter":
              return version(bench.Increment({ id: key, by: 1 }, options));
            default:
              return version(bench.TickOne({ id: key }, options));
          }
        };
        // What each command took, and with `lag`: how long after its answer the
        // view had it, and how many reads of the view that took.
        const ms: Array<number> = [];
        const behind: Array<number> = [];
        const reads: Array<number> = [];
        for (let i = 0; i < n; i++) {
          const key = fresh ? `${id}-${i}` : id;
          const started = Date.now();
          const committed = yield* send(key);
          const answered = Date.now();
          ms.push(answered - started);
          if (lag) {
            let tries = 0;
            while (true) {
              tries += 1;
              const view = yield* ones.get(One.ref(key)).pipe(Effect.orDie);
              if (Option.isSome(view) && view.value.count >= committed) break;
              // Missed: answer, and don't spin on the server after the client gave up.
              if (Date.now() - answered > LAG_BUDGET_MS) {
                return yield* Effect.die(
                  new Error(`${key}'s view never reached ${committed} in ${LAG_BUDGET_MS} ms`),
                );
              }
              // A pause between reads: a loop of reads with none starves workerd's
              // timers, and so the alarm that delivers to the view (cloudflare/workerd#9052).
              yield* Effect.sleep("1 millis");
            }
            behind.push(Date.now() - answered);
            reads.push(tries);
          }
        }
        return yield* HttpServerResponse.json({ ms, behind, reads });
      }
      case "ready":
        return HttpServerResponse.text("ok");
      case "increment":
        return yield* HttpServerResponse.json(
          yield* increment(url.searchParams.get("command") ?? undefined),
        );
      case "receipt":
        return yield* HttpServerResponse.json(
          yield* counters
            .receipt(new Increment({ id, by }), {
              commandId: url.searchParams.get("command") ?? "",
            })
            .pipe(
              Effect.map((receipt) =>
                receipt === undefined
                  ? { receipt: null }
                  : {
                      accepted: receipt.reply.total,
                      version: receipt.version,
                      events: receipt.events.length,
                    },
              ),
              Effect.catchTag("CommandIdReused", (reused) =>
                Effect.succeed({ rejected: reused._tag }),
              ),
            ),
        );
      case "again": {
        const first = yield* increment(`again-${id}`);
        const second = yield* increment(`again-${id}`);
        return yield* HttpServerResponse.json({ first, second });
      }
      case "give": {
        const commandId = url.searchParams.get("id");
        return yield* HttpServerResponse.json(
          yield* giving
            .send(
              new Give({ from: id, to: url.searchParams.get("to") ?? "", by }),
              commandId === null ? {} : { commandId },
            )
            .pipe(
              Effect.map((receipt) => ({
                accepted: receipt.reply.total,
                commits: receipt.commits,
              })),
              Effect.catchTag("Short", (rejection) => Effect.succeed({ rejected: rejection._tag })),
            ),
        );
      }
      case "give-own":
        return yield* HttpServerResponse.json(
          yield* givingOwn.send(new GiveOwn({ to: url.searchParams.get("to") ?? "", by })).pipe(
            Effect.provideService(Owner, id),
            Effect.map((receipt) => ({
              accepted: receipt.reply.total,
              commits: receipt.commits,
            })),
            Effect.catchTag("Short", (rejection) => Effect.succeed({ rejected: rejection._tag })),
          ),
        );
      case "import": {
        const n = Number(url.searchParams.get("n") ?? "1");
        const at = url.searchParams.get("at");
        const options = {
          commandId: url.searchParams.get("id") ?? `import:${id}`,
          expectedVersion: Number(url.searchParams.get("expected") ?? "0"),
        };
        const step = Number(url.searchParams.get("step") ?? "1");
        const stamped = <E>(event: E, i: number) =>
          at === null ? event : { event, at: DateTime.makeUnsafe(Number(at) + i * step) };
        const imported: Effect.Effect<
          { readonly version: number },
          UnexpectedVersion | ImportOutOfOrder
        > =
          url.searchParams.get("on") === "echo"
            ? echoes.import(
                Echo.ref(id),
                Array.from({ length: n }, (_, i) => stamped(new Mirrored({ by: 1 }), i)),
                options,
              )
            : counters.import(
                Counter.ref(id),
                Array.from({ length: n }, (_, i) => stamped(new Incremented({ by: 1 }), i)),
                options,
              );
        return yield* HttpServerResponse.json(
          yield* imported.pipe(
            Effect.map((receipt) => ({ version: receipt.version })),
            Effect.catchTag("UnexpectedVersion", (refused) =>
              Effect.succeed({ rejected: refused._tag, version: refused.version }),
            ),
            Effect.catchTag("ImportOutOfOrder", (refused) =>
              Effect.succeed({ rejected: refused._tag, index: refused.index }),
            ),
          ),
        );
      }
      case "times": {
        const read = yield* times.get(Counter.ref(id)).pipe(Effect.orDie);
        return yield* HttpServerResponse.json(
          Option.getOrElse(read, () => ({ first: 0, last: 0 })),
        );
      }
      case "counter":
        return yield* HttpServerResponse.json(yield* counters.get(id));
      case "echo":
        return yield* HttpServerResponse.json(yield* echoes.get(id));
      case "total": {
        const total = yield* totals.get(Counter.ref(id)).pipe(Effect.orDie);
        return yield* HttpServerResponse.json(
          Option.getOrElse(total, () => ({ total: 0, increments: 0 })),
        );
      }
      case "totals": {
        const order = url.searchParams.get("order");
        const take = url.searchParams.get("take");
        const after = url.searchParams.get("after");
        const page = yield* totals.list(Counter.ref(id), {
          ...(order === "asc" || order === "desc" ? { order } : {}),
          ...(take === null ? {} : { take: Number(take) }),
          ...(after === null ? {} : { after: Number(after) }),
        });
        return yield* HttpServerResponse.json({
          totals: page.entries.map((entry) => entry.state?.total ?? null),
          cursor: page.cursor,
        });
      }
      case "hidden": {
        const version = Number(url.searchParams.get("version") ?? "1");
        const total = yield* hidden
          .get(Counter.ref(id), { atLeast: { stream: `Counter/${id}`, version } })
          .pipe(Effect.orDie);
        return yield* HttpServerResponse.json(Option.getOrElse(total, () => ({ total: 0 })));
      }
      case "record": {
        const receipt = yield* counters.send(new Increment({ id, by })).pipe(Effect.orDie);
        // Read straight after caughtUp, without polling: the projection is fed by the view.
        yield* progress.caughtUp(receipt, { timeout: "60 seconds" }).pipe(Effect.orDie);
        const { entries } = yield* recorded.list(Counter.ref(id));
        return yield* HttpServerResponse.json(entries.map((entry) => entry.event.total));
      }
      case "tally": {
        const receipt = yield* counters.send(new Increment({ id, by })).pipe(Effect.orDie);
        // A rebuild's first input to a key waits for its catch-up run: allow minutes.
        yield* internals.caughtUp.get("Tallies")!(receipt, { timeout: "5 minutes" }).pipe(
          Effect.orDie,
        );
        const { entries } = yield* tallies.list(tallyKey(id) ?? id);
        return yield* HttpServerResponse.json(entries.map((entry) => entry.event.by));
      }
      case "drained": {
        const { entries } = yield* drained.list(id, { take: 1_000 });
        return yield* HttpServerResponse.json(entries.map((entry) => entry.event.counter));
      }
      case "generation":
        return yield* HttpServerResponse.json(
          internals.kernel.generationOf("projection", "TallyWriter"),
        );
      case "replay": {
        if (Option.isNone(replays)) return HttpServerResponse.text("Not Found", { status: 404 });
        const replay = yield* replays.value.get(Counter.ref(id)).pipe(Effect.orDie);
        return yield* HttpServerResponse.json(
          Option.getOrElse(replay, () => ({ total: 0, increments: 0 })),
        );
      }
      case "order-log": {
        const { entries } = yield* orderLogs.list(id).pipe(Effect.orDie);
        return yield* HttpServerResponse.json(
          entries.map((entry) => ({
            counter: entry.event.counter,
            at: DateTime.toEpochMillis(entry.envelope.at),
          })),
        );
      }
      case "ordered": {
        if (Option.isNone(ordered)) return HttpServerResponse.text("Not Found", { status: 404 });
        const { entries } = yield* ordered.value.list(id);
        return yield* HttpServerResponse.json(entries.map((entry) => entry.event.counter));
      }
      case "place":
        yield* holds.send(new PlaceHold({ id }));
        return yield* HttpServerResponse.json(yield* holds.get(id));
      case "release":
        yield* holds.send(new ReleaseHold({ id }));
        return yield* HttpServerResponse.json(yield* holds.get(id));
      case "hold":
        return yield* HttpServerResponse.json(yield* holds.get(id));
      case "vault":
        return yield* HttpServerResponse.json(
          yield* runCases(id).pipe(Effect.provideService(Domain.Vault, vault)),
        );
      case "write": {
        const receipt = yield* memos.send(
          new Write({ id, text: url.searchParams.get("text") ?? "" }),
        );
        return yield* HttpServerResponse.json({ version: receipt.version });
      }
      case "redact": {
        const rewriteId = url.searchParams.get("id");
        const receipt = yield* memos
          .rewrite(
            id,
            new Redact({ word: url.searchParams.get("word") ?? "" }),
            rewriteId === null ? {} : { rewriteId },
          )
          .pipe(Effect.orDie);
        yield* memos.rewritten(receipt, { timeout: "30 seconds" }).pipe(Effect.orDie);
        const text = yield* memoTexts.get(Memo.ref(id)).pipe(Effect.orDie);
        return yield* HttpServerResponse.json({
          changed: receipt.changed,
          lines: (yield* memos.get(id)).lines,
          text: Option.getOrNull(text)?.text ?? null,
        });
      }
      case "squash": {
        const receipt = yield* memos.compact(id, MemoForward).pipe(Effect.orDie);
        const events = yield* internals.aggregates.get("Memo")!.events!(id);
        const text = yield* memoTexts.get(Memo.ref(id)).pipe(Effect.orDie);
        return yield* HttpServerResponse.json({
          version: receipt.version,
          compacted: receipt.compacted,
          events: events.map((row) => (row.event as { readonly _tag: string })._tag),
          lines: (yield* memos.get(id)).lines,
          text: Option.getOrNull(text)?.text ?? null,
        });
      }
      case "trip":
        yield* stumbles.send(new Trip({ id }));
        return yield* HttpServerResponse.json(yield* stumbles.get(id));
      case "stumble":
        return yield* HttpServerResponse.json(yield* stumbles.get(id));
      case "relay": {
        const left = Number(url.searchParams.get("hops") ?? "1");
        yield* hops.send(new Pass({ id: `${id}-${left}`, chain: id, left }));
        return yield* HttpServerResponse.json(yield* hops.get(`${id}-${left}`));
      }
      case "hop":
        return yield* HttpServerResponse.json(yield* hops.get(id));
      default:
        return HttpServerResponse.text("Not Found", { status: 404 });
    }
  });
});
