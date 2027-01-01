/**
 * The cases every Domain platform passes, driven over HTTP against a front
 * serving {@link app} over the conformance model. Each case uses keys of
 * its own, unique to the run, so a retried or repeated run starts fresh.
 */
import { expect } from "@alchemy.run/test";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { caseNames } from "../vault/cases.ts";
import { ConformanceApi, RECEIPT_RETENTION, SECRET } from "./model.ts";

type TestFn = (
  name: string,
  effect: Effect.Effect<void, any, any>,
  options?: {
    readonly timeout?: number;
    readonly tags?: ReadonlyArray<string>;
    readonly exclusive?: boolean;
  },
) => void;

export interface ConformanceOptions {
  readonly test: TestFn;
  /** The front's base URL, once it is deployed. */
  readonly url: Effect.Effect<string, any, any>;
  /** Where the platform runs: on this machine, or in a cloud. */
  readonly kind: "local" | "live";
  /** How long a case waits for asynchronous work (deliveries, sagas, timers). */
  readonly within?: number;
  /**
   * Cases the platform fails for a reason of its own, each named with the
   * error where it is listed: `backlog` is the projection that drains
   * minutes of work with nothing else arriving.
   */
  readonly unsupported?: ReadonlyArray<"backlog">;
}

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

const get = Effect.fn(function* <T>(base: string, path: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.get(`${base}${path}`);
  if (response.status !== 200) {
    return yield* Effect.fail(
      new Error(`${path} answered ${response.status}: ${yield* response.text}`),
    );
  }
  return (yield* response.json) as T;
});

/** Wait for the front to serve. */
export const waitForReady = Effect.fn(
  function* (url: string) {
    // `/ready` answers plain text: only its status says the front serves.

    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${url}/ready`);
    if (response.status !== 200) return yield* Effect.fail("not ready");
  },
  Effect.catch(() => Effect.fail("not ready")),
  Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
  (effect) => effect.pipe(Effect.ignore),
);

/**
 * The first frame a live read's WebSocket receives, opened by hand at an
 * Api's URL: what any caller sees, cursor included, without the client.
 */
export const liveFrame = Effect.fn(
  function* (
    api: string,
    read: { readonly tag: string; readonly key: string; readonly cursor?: number },
  ) {
    const request = {
      id: 1,
      tag: read.tag,
      payload: { key: read.key },
      ...(read.cursor === undefined ? {} : { cursor: read.cursor }),
    };
    const socket = yield* Socket.makeWebSocket(
      `${api.replace(/^http/, "ws")}?read=${encodeURIComponent(JSON.stringify(request))}`,
    );
    const pull = yield* Socket.readerString(socket);
    for (;;) {
      const [text] = yield* pull;
      if (text !== undefined) return JSON.parse(text) as Record<string, unknown>;
    }
  },
  Effect.scoped,
  Effect.timeout("10 seconds"),
  Effect.provide(Socket.layerWebSocketConstructorGlobal),
);

/**
 * The frames an `events` live read receives, opened by hand at an Api's
 * URL, until it has been sent `count` entries.
 */
export const liveFrames = Effect.fn(
  function* (
    api: string,
    read: { readonly tag: string; readonly key: string; readonly cursor?: number },
    count: number,
  ) {
    const request = {
      id: 1,
      tag: read.tag,
      payload: { key: read.key },
      ...(read.cursor === undefined ? {} : { cursor: read.cursor }),
    };
    const socket = yield* Socket.makeWebSocket(
      `${api.replace(/^http/, "ws")}?read=${encodeURIComponent(JSON.stringify(request))}`,
    );
    const pull = yield* Socket.readerString(socket);
    const frames: Array<{
      readonly _tag: string;
      readonly cursor: number;
      readonly values?: ReadonlyArray<{ readonly _tag?: string }>;
    }> = [];
    let entries = 0;
    while (entries < count) {
      const [text] = yield* pull;
      if (text === undefined) continue;
      const frame = JSON.parse(text) as (typeof frames)[number];
      frames.push(frame);
      entries += (frame.values ?? []).filter((value) => value._tag !== "CaughtUp").length;
    }
    return frames;
  },
  Effect.scoped,
  Effect.provide(Socket.layerWebSocketConstructorGlobal),
);

/** A client whose live reads send `ticket` (see `Ticket`): Bun's WebSocket takes headers. */
const clientWith = (base: string, ticket: string) =>
  ConformanceApi.clientWebSocket(`${base}/api`).pipe(
    Effect.provideService(Socket.WebSocketConstructor, (socketUrl, protocols) => {
      const init = { protocols, headers: { "x-ticket": ticket } };
      return new WebSocket(socketUrl, init as unknown as string[]);
    }),
  );

/** Open a ticketed live read of a counter's total, and wait for its first frame (or one with `first`). */
const watchTicketed = Effect.fn(function* (
  api: Effect.Success<ReturnType<typeof clientWith>>,
  id: string,
  first: number | undefined,
  within: number,
) {
  const seen = yield* Queue.unbounded<number | undefined>();
  const read = yield* api.TicketedTotal.watch(id).pipe(
    Stream.runForEach((frame) => Queue.offer(seen, frame.state?.total)),
    Effect.flip,
    Effect.forkScoped,
  );
  // The view folds the increment eventually: frames before it carry less.
  const next = Queue.take(seen).pipe(Effect.timeout(within));
  let total = yield* next;
  while (first !== undefined && total !== first) total = yield* next;
  return { seen, read };
});

/** Inputs in the backlog case, each a second's work for one projection key. */
const BACKLOG_INPUTS = 150;

/** How long a refused read may take: well under a read's wait for `atLeast`. */
const AT_ONCE = "5 seconds";

export const conformance = ({
  test,
  url,
  kind,
  within = 30_000,
  unsupported = [],
}: ConformanceOptions) => {
  const options = { timeout: 120_000, tags: [kind] };
  /** GET a route of the front. */
  const call = <T>(path: string) => Effect.flatMap(url, (base) => get<T>(base, path));
  const eventually = <T>(path: string, until: (value: T) => boolean, budget = within) =>
    call<T>(path).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until,
        times: Math.ceil(budget / 500),
      }),
    );

  test(
    "a Vault keeps each subject's key on the host: values open, and stop opening once shredded",
    Effect.gen(function* () {
      expect(yield* call(`/vault/${fresh("vault")}`)).toEqual(
        Object.fromEntries(caseNames.map((name) => [name, true])),
      );
    }),
    options,
  );

  test(
    "a rewrite changes an instance's events, its state and its view, once per id",
    Effect.gen(function* () {
      const id = fresh("rewrite");
      yield* call(`/write/${id}?text=${encodeURIComponent("sam was here")}`);
      expect(yield* call(`/write/${id}?text=hello`)).toEqual({ version: 2 });
      expect(yield* call(`/redact/${id}?word=sam&id=r-1`)).toEqual({
        changed: 1,
        lines: ["", "hello"],
        // The view folded its inputs again: a blank first line joins as none.
        text: "hello",
      });
      // The same run again answers as it did, and a new one finds nothing left to change.
      expect(yield* call(`/redact/${id}?word=sam&id=r-1`)).toMatchObject({ changed: 1 });
      expect(yield* call(`/redact/${id}?word=sam&id=r-2`)).toMatchObject({ changed: 0 });
      // The instance takes commands again, at the version it had.
      expect(yield* call(`/write/${id}?text=again`)).toEqual({ version: 3 });
    }),
    options,
  );

  test(
    "a compaction leaves the roll-up, the same state, and an instance that goes on",
    Effect.gen(function* () {
      const id = fresh("compact");
      yield* call(`/write/${id}?text=a`);
      yield* call(`/write/${id}?text=b`);
      expect(yield* call(`/squash/${id}`)).toMatchObject({
        version: 3,
        compacted: 2,
        events: ["MemoBroughtForward"],
        lines: ["a", "b"],
      });
      expect(yield* call(`/write/${id}?text=c`)).toEqual({ version: 4 });
      // The view kept what it built, without folding the roll-up, and follows what comes after.
      yield* eventually<{ readonly text: string | null }>(
        `/redact/${id}?word=nothing-has-this`,
        ({ text }) => text === "a|b|c",
      );
    }),
    options,
  );

  test(
    "a rewrite after a compaction reaches the events the view kept",
    Effect.gen(function* () {
      const id = fresh("compact-rewrite");
      yield* call(`/write/${id}?text=${encodeURIComponent("sam was here")}`);
      yield* call(`/write/${id}?text=hello`);
      yield* call(`/squash/${id}`);
      // The instance holds the roll-up alone; the view holds its copy of both lines.
      expect(yield* call(`/redact/${id}?word=sam`)).toEqual({
        changed: 1,
        lines: ["", "hello"],
        text: "hello",
      });
      expect(yield* call(`/write/${id}?text=again`)).toEqual({ version: 4 });
      yield* eventually<{ readonly text: string | null }>(
        `/redact/${id}?word=nothing-has-this`,
        ({ text }) => text === "hello|again",
      );
    }),
    options,
  );

  test(
    "a command commits and replies with the new state",
    Effect.gen(function* () {
      const id = fresh("commit");
      expect(yield* call(`/increment/${id}?by=2`)).toMatchObject({ accepted: 2 });
      expect(yield* call(`/increment/${id}?by=3`)).toMatchObject({ accepted: 5 });
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 5 });
    }),
    options,
  );

  test(
    "a live read is pushed over a WebSocket",
    Effect.gen(function* () {
      const id = fresh("live");
      const base = yield* url;
      // A platform that can't hold the read's socket answers 501, and the
      // client gives up instead of falling back to polling.
      const api = yield* ConformanceApi.clientWebSocket(`${base}/api`);
      const watched = yield* api.CounterTotal.watch(id).pipe(
        Stream.takeUntil((frame) => frame.state?.total === 5),
        Stream.runCollect,
        Effect.timeout(within),
        Effect.forkChild,
      );
      yield* Effect.sleep("1 second");
      yield* call(`/increment/${id}?by=2`);
      yield* call(`/increment/${id}?by=3`);
      const frames = [...(yield* Fiber.join(watched))];
      const totals = frames.map((frame) => frame.state?.total ?? 0);
      expect(totals.at(-1)).toBe(5);
      expect(totals).toEqual([...totals].sort((a, b) => a - b));
      // Each frame says the fact it reflects: none before the first, then the last one applied.
      const seqOf = { 0: null, 2: 1, 5: 2 } as Record<number, number | null>;
      expect(frames.map((frame) => frame.position)).toEqual(
        totals.map((total) =>
          seqOf[total] === null ? null : { stream: `Counter/${id}`, seq: seqOf[total] },
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal)),
    options,
  );

  test(
    "a refused read looks the same for a key with history and one without",
    Effect.gen(function* () {
      const has = fresh("hidden");
      const none = fresh("never");
      yield* call(`/increment/${has}?by=1`);
      yield* call(`/hidden/${has}?version=1`);
      const base = yield* url;
      const api = yield* ConformanceApi.clientWebSocket(`${base}/api`);
      for (const key of [has, none]) {
        // A version neither key has reached: the read is refused before it waits.
        const atLeast = { stream: `Counter/${key}`, version: 5 };
        const refusals = yield* Effect.all([
          api.HiddenTotal.get(key, { atLeast }).pipe(Effect.flip),
          api.HiddenTotal.snapshot(key, { atLeast }).pipe(Effect.flip),
          api.HiddenTotal.list(key, { atLeast }).pipe(Effect.flip),
          api.HiddenTotal.events(key).pipe(Stream.runHead, Effect.flip),
          api.HiddenTotal.events(key, { after: 5 }).pipe(Stream.runHead, Effect.flip),
          api.HiddenTotal.watch(key).pipe(Stream.runHead, Effect.flip),
          // A cursor the domain never hands out is no shortcut past `validate` (#4039).
          ...[-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].map((after) =>
            api.HiddenTotal.events(key, { after }).pipe(Stream.runHead, Effect.flip),
          ),
        ]).pipe(Effect.timeout(AT_ONCE));
        expect(refusals.map((refusal) => refusal._tag)).toEqual(Array(10).fill("Hidden"));
      }
    }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal)),
    options,
  );

  test(
    "a live read's history arrives in pages, each with the cursor to resume from",
    Effect.gen(function* () {
      const id = fresh("pages");
      const EVENTS = 250;
      const { version } = yield* call<{ readonly version: number }>(`/import/${id}?n=${EVENTS}`);
      expect(version).toBe(EVENTS);
      // The history is what the view has applied when the read opens; a view
      // still applying the import sends the rest one push per event. The
      // import reaches the view in batches, so it applies all of it promptly.
      const total = yield* eventually<{ readonly increments: number }>(
        `/total/${id}`,
        (view) => view.increments === EVENTS,
      );
      expect(total.increments).toBe(EVENTS);
      const api = `${yield* url}/api`;
      const frames = yield* liveFrames(api, { tag: "CounterTotal.events", key: id }, EVENTS).pipe(
        Effect.timeout(within),
      );
      // No frame carries more than a page, and each names where its last entry leaves the read.
      const chunks = frames.filter((frame) => frame._tag === "Chunk");
      expect(chunks.length).toBeGreaterThanOrEqual(3);
      // The whole history arrives in full pages, not an event at a time.
      expect(chunks.length).toBeLessThanOrEqual(Math.ceil(EVENTS / 100) + 1);
      for (const chunk of chunks) expect(chunk.values!.length).toBeLessThanOrEqual(100);
      const cursors = chunks.map((chunk) => chunk.cursor);
      expect(cursors).toEqual([...cursors].sort((a, b) => a - b));
      expect(cursors.at(-1)).toBe(EVENTS);
      // A client cut off after a page resumes from its cursor, and is sent the rest once.
      const from = chunks[0]!.cursor;
      expect(from).toBeLessThan(EVENTS);
      const rest = yield* liveFrames(
        api,
        { tag: "CounterTotal.events", key: id, cursor: from },
        EVENTS - from,
      ).pipe(Effect.timeout(within));
      const sent = rest.flatMap((frame) =>
        (frame.values ?? []).filter((value) => value._tag !== "CaughtUp"),
      );
      expect(sent).toHaveLength(EVENTS - from);
    }),
    options,
  );

  test(
    "a refused live read carries nothing of the key's state",
    Effect.gen(function* () {
      const has = fresh("hidden");
      const none = fresh("never");
      for (const by of [1, 2]) yield* call(`/increment/${has}?by=${by}`);
      yield* call(`/hidden/${has}?version=2`);
      const api = `${yield* url}/api`;
      for (const read of [
        { tag: "HiddenTotal.watch" },
        // A resume cursor is no shortcut past `validate`.
        { tag: "HiddenTotal.watch", cursor: 0 },
        { tag: "HiddenTotal.events" },
        { tag: "HiddenTotal.events", cursor: 5 },
      ]) {
        const [withHistory, withNone] = yield* Effect.all([
          liveFrame(api, { ...read, key: has }),
          liveFrame(api, { ...read, key: none }),
        ]);
        expect(withHistory._tag).toBe("Exit");
        // The same refusal, and the cursor the caller sent: never the key's.
        expect(withHistory).toEqual(withNone);
      }
    }),
    options,
  );

  test(
    "a live read is judged again when its middleware's verdict runs out, with no commit",
    Effect.gen(function* () {
      const id = fresh("ticket");
      yield* call(`/increment/${id}?by=1`);
      const base = yield* url;

      // Still signed in: each verdict holds 2 seconds, and the read rides over every close.
      const signedIn = yield* watchTicketed(yield* clientWith(base, "for:2000"), id, 1, within);
      yield* Effect.sleep("6 seconds");
      expect(yield* Queue.size(signedIn.seen)).toBe(0);
      yield* call(`/increment/${id}?by=2`);
      expect(yield* Queue.take(signedIn.seen).pipe(Effect.timeout(within))).toBe(3);

      // A ticket that expires: once it has, the read ends with the middleware's rejection.
      const expiring = yield* watchTicketed(
        yield* clientWith(base, `until:${(yield* Clock.currentTimeMillis) + 5_000}`),
        id,
        3,
        within,
      );
      const ended = yield* Fiber.join(expiring.read).pipe(Effect.timeout(within));
      expect(ended._tag).toBe("Expired");
      expect(yield* Queue.size(expiring.seen)).toBe(0);
      expect(yield* Queue.size(signedIn.seen)).toBe(0);
    }).pipe(Effect.scoped),
    options,
  );

  test(
    "each live read on one key closes when its own verdict runs out",
    Effect.gen(function* () {
      const id = fresh("shared-ticket");
      yield* call(`/increment/${id}?by=1`);
      const base = yield* url;
      const start = yield* Clock.currentTimeMillis;
      const offsets = [6_000, 8_000, 10_000, 12_000, 14_000];
      yield* Effect.forEach(
        offsets,
        (offset) =>
          Effect.gen(function* () {
            const until = start + offset;
            const api = yield* clientWith(base, `until:${until}`);
            const { read } = yield* watchTicketed(api, id, undefined, within);
            const ended = yield* Fiber.join(read).pipe(Effect.timeout(within));
            const endedAt = yield* Clock.currentTimeMillis;
            expect(ended._tag).toBe("Expired");
            // Allow for clock skew between the runner and a live host.
            expect(endedAt).toBeGreaterThanOrEqual(until - 1_000);
            expect(endedAt - until).toBeLessThan(5_000);
          }),
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.scoped),
    options,
  );

  test(
    "a defect reaches the client as a generic error",
    Effect.gen(function* () {
      const base = yield* url;
      const api = yield* ConformanceApi.clientWebSocket(`${base}/api`);
      const exit = yield* api.Explode({ id: fresh("explode") }).pipe(Effect.exit);
      if (!Exit.isFailure(exit)) return yield* Effect.die("Explode committed");
      expect(Cause.hasDies(exit.cause)).toBe(true);
      expect(String((Cause.squash(exit.cause) as { message?: unknown }).message)).toBe(
        "Internal server error",
      );
      expect(Cause.pretty(exit.cause)).not.toContain(SECRET);
    }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal)),
    options,
  );

  test(
    "a rejected command commits nothing",
    Effect.gen(function* () {
      const id = fresh("reject");
      expect(yield* call(`/increment/${id}?by=11`)).toEqual({ rejected: "TooBig" });
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 0 });
    }),
    options,
  );

  test(
    "a command sent again once its receipt is past retention is decided again",
    Effect.gen(function* () {
      const id = fresh("retained");
      expect(yield* call(`/increment/${id}?command=first`)).toEqual({ accepted: 1, version: 1 });
      expect(yield* call(`/increment/${id}?command=first`)).toEqual({ accepted: 1, version: 1 });
      yield* Effect.sleep(
        Duration.sum(Duration.fromInputUnsafe(RECEIPT_RETENTION), Duration.seconds(5)),
      );
      // The commit deletes receipts past their window (a runner's sweep may have already).
      expect(yield* call(`/increment/${id}`)).toEqual({ accepted: 2, version: 2 });
      expect(yield* call(`/receipt/${id}?command=first`)).toEqual({ receipt: null });
      expect(yield* call(`/increment/${id}?command=first`)).toEqual({ accepted: 3, version: 3 });
    }),
    options,
  );

  test(
    "a receipt reads back what a command id committed, without sending it again",
    Effect.gen(function* () {
      const id = fresh("receipt");
      expect(yield* call(`/receipt/${id}?by=2&command=first`)).toEqual({ receipt: null });
      expect(yield* call(`/increment/${id}?by=2&command=first`)).toEqual({
        accepted: 2,
        version: 1,
      });
      expect(yield* call(`/increment/${id}?by=1`)).toEqual({ accepted: 3, version: 2 });
      // The first command's receipt, as it was answered, however far the instance has moved.
      expect(yield* call(`/receipt/${id}?by=2&command=first`)).toEqual({
        accepted: 2,
        version: 1,
        events: 1,
      });
      // The id was accepted for another input.
      expect(yield* call(`/receipt/${id}?by=3&command=first`)).toEqual({
        rejected: "CommandIdReused",
      });
      // A rejected command accepted nothing, and an id is scoped to its instance.
      expect(yield* call(`/increment/${id}?by=11&command=big`)).toEqual({ rejected: "TooBig" });
      expect(yield* call(`/receipt/${id}?by=11&command=big`)).toEqual({ receipt: null });
      expect(yield* call(`/receipt/${fresh("receipt")}?by=2&command=first`)).toEqual({
        receipt: null,
      });
      // Reading sent nothing.
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 3 });
    }),
    options,
  );

  test(
    "a command sent twice under one id commits once",
    Effect.gen(function* () {
      const id = fresh("dedupe");
      const { first, second } = yield* call<{ first: unknown; second: unknown }>(
        `/again/${id}?by=4`,
      );
      expect(first).toEqual(second);
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 4 });
    }),
    options,
  );

  test(
    "a view lists its entries a page at a time, in either order",
    Effect.gen(function* () {
      const id = fresh("pages");
      for (const by of [1, 2, 3, 4, 5]) yield* call(`/increment/${id}?by=${by}`);
      yield* eventually<{ increments: number }>(`/total/${id}`, (view) => view.increments === 5);
      type Page = { totals: ReadonlyArray<number>; cursor: number | null };
      const newest = yield* call<Page>(`/totals/${id}?order=desc&take=2`);
      expect(newest).toEqual({ totals: [15, 10], cursor: 4 });
      expect(yield* call<Page>(`/totals/${id}?order=desc&take=2&after=4`)).toEqual({
        totals: [6, 3],
        cursor: 2,
      });
      expect(yield* call<Page>(`/totals/${id}?order=desc&take=2&after=2`)).toEqual({
        totals: [1],
        cursor: null,
      });
      expect(yield* call<Page>(`/totals/${id}?take=2&after=2`)).toEqual({
        totals: [6, 10],
        cursor: 4,
      });
      expect(yield* call<Page>(`/totals/${id}?take=2&after=4`)).toEqual({
        totals: [15],
        cursor: null,
      });
      // A take or cursor that is not a number is none at all; an infinite one is no bound.
      const all = [1, 3, 6, 10, 15];
      for (const [query, totals] of [
        ["take=NaN", all],
        ["after=NaN", all],
        ["take=Infinity", all],
        ["after=-Infinity", all],
        ["after=-1", all],
        ["after=Infinity", []],
        ["order=desc&after=Infinity", [...all].reverse()],
        ["order=desc&after=-Infinity", []],
        ["order=desc&after=-1", []],
        // A fractional cursor sits between two entries, and a fractional take rounds down.
        ["after=1.5", [3, 6, 10, 15]],
        ["order=desc&after=2.5", [3, 1]],
        ["take=1.5&after=2", [6]],
      ] as const) {
        expect((yield* call<Page>(`/totals/${id}?${query}`)).totals, query).toEqual(totals);
      }
    }),
    options,
  );

  test(
    "commands to one instance run one at a time",
    Effect.gen(function* () {
      const id = fresh("serial");
      yield* Effect.forEach(
        Array.from({ length: 10 }, (_, i) => i),
        () => call(`/increment/${id}?by=1`),
        { concurrency: "unbounded", discard: true },
      );
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 10 });
    }),
    options,
  );

  test(
    "a decision commits to every instance it reads",
    Effect.gen(function* () {
      const [from, to] = [fresh("give-from"), fresh("give-to")];
      yield* call(`/increment/${from}?by=5`);
      expect(yield* call(`/give/${from}?to=${to}&by=3`)).toEqual({
        accepted: 2,
        commits: [
          { stream: `Counter/${from}`, version: 2 },
          { stream: `Counter/${to}`, version: 1 },
        ],
      });
      expect(yield* call(`/counter/${from}`)).toEqual({ total: 2 });
      expect(yield* call(`/counter/${to}`)).toEqual({ total: 3 });
      // Each instance takes its own commands again, and its view follows.
      expect(yield* call(`/increment/${to}?by=1`)).toMatchObject({ accepted: 4 });
      const view = yield* eventually<{ total: number }>(`/total/${to}`, (v) => v.total === 4);
      expect(view).toMatchObject({ total: 4 });
    }),
    options,
  );

  test(
    "a rejected decision commits nothing",
    Effect.gen(function* () {
      const [from, to] = [fresh("short-from"), fresh("short-to")];
      yield* call(`/increment/${from}?by=2`);
      expect(yield* call(`/give/${from}?to=${to}&by=3`)).toEqual({ rejected: "Short" });
      expect(yield* call(`/counter/${from}`)).toEqual({ total: 2 });
      expect(yield* call(`/counter/${to}`)).toEqual({ total: 0 });
    }),
    options,
  );

  test(
    "a decision sent twice under one id commits once",
    Effect.gen(function* () {
      const [from, to] = [fresh("once-from"), fresh("once-to")];
      yield* call(`/increment/${from}?by=5`);
      const first = yield* call(`/give/${from}?to=${to}&by=2&id=give-${from}`);
      expect(yield* call(`/give/${from}?to=${to}&by=2&id=give-${from}`)).toEqual(first);
      expect(yield* call(`/counter/${from}`)).toEqual({ total: 3 });
      expect(yield* call(`/counter/${to}`)).toEqual({ total: 2 });
    }),
    options,
  );

  test(
    "decisions that share instances commit one at a time, in both directions",
    Effect.gen(function* () {
      const [left, right] = [fresh("swap-left"), fresh("swap-right")];
      yield* call(`/increment/${left}?by=10`);
      yield* call(`/increment/${right}?by=10`);
      type Given = { accepted?: number; rejected?: string };
      const results = yield* Effect.forEach(
        Array.from({ length: 12 }, (_, i) => i),
        (i) =>
          call<Given>(
            i % 2 === 0 ? `/give/${left}?to=${right}&by=4` : `/give/${right}?to=${left}&by=4`,
          ),
        { concurrency: "unbounded" },
      );
      const totals = [
        (yield* call<{ total: number }>(`/counter/${left}`)).total,
        (yield* call<{ total: number }>(`/counter/${right}`)).total,
      ];
      // Nothing is lost or made up, and nobody goes below zero.
      expect(totals[0]! + totals[1]!).toBe(20);
      expect(Math.min(...totals)).toBeGreaterThanOrEqual(0);
      expect(results.filter((result) => result.accepted !== undefined).length).toBeGreaterThan(0);
    }),
    options,
  );

  test(
    "a decision's command is served by an Api, with no target",
    Effect.gen(function* () {
      const [from, to] = [fresh("api-from"), fresh("api-to")];
      const base = yield* url;
      yield* call(`/increment/${from}?by=5`);
      const api = yield* ConformanceApi.clientHttp(`${base}/api`);
      const receipt = yield* api.Give({ from, to, by: 3 });
      expect(receipt.reply).toEqual({ total: 2 });
      expect(receipt.commits.map((commit) => commit.stream)).toEqual([
        `Counter/${from}`,
        `Counter/${to}`,
      ]);
      expect(yield* Effect.flip(api.Give({ from, to, by: 30 }))).toMatchObject({ _tag: "Short" });
    }).pipe(Effect.scoped),
    options,
  );

  test(
    "a command with no id in its input goes to the instance its caller's context names",
    Effect.gen(function* () {
      const [mine, theirs] = [fresh("own-mine"), fresh("own-theirs")];
      const api = yield* ConformanceApi.clientHttp(`${yield* url}/api`);
      const first = yield* api.IncrementOwn({ by: 2 }, { headers: { "x-owner": mine } });
      const second = yield* api.IncrementOwn({ by: 3 }, { headers: { "x-owner": mine } });
      const other = yield* api.IncrementOwn({ by: 7 }, { headers: { "x-owner": theirs } });
      expect([first, second, other].map((receipt) => [receipt.stream, receipt.version])).toEqual([
        [`Counter/${mine}`, 1],
        [`Counter/${mine}`, 2],
        [`Counter/${theirs}`, 1],
      ]);
      expect(yield* call(`/counter/${mine}`)).toEqual({ total: 5 });
      expect(yield* call(`/counter/${theirs}`)).toEqual({ total: 7 });
      // The instance's other commands still name it in their input.
      expect(yield* call(`/increment/${mine}?by=1`)).toMatchObject({ accepted: 6 });
      // A caller the middleware refuses reaches no instance.
      expect(yield* Effect.flip(api.IncrementOwn({ by: 1 }))).toMatchObject({ _tag: "Unsigned" });
    }).pipe(Effect.scoped),
    options,
  );

  test(
    "a decision reads the instance its caller's context names, and commits to it",
    Effect.gen(function* () {
      const [from, to] = [fresh("own-from"), fresh("own-to")];
      const api = yield* ConformanceApi.clientHttp(`${yield* url}/api`);
      const signed = { headers: { "x-owner": from } };
      yield* call(`/increment/${from}?by=5`);
      const receipt = yield* api.GiveOwn({ to, by: 3 }, signed);
      expect(receipt.reply).toEqual({ total: 2 });
      expect(receipt.commits).toEqual([
        { stream: `Counter/${from}`, version: 2 },
        { stream: `Counter/${to}`, version: 1 },
      ]);
      expect(yield* Effect.flip(api.GiveOwn({ to, by: 30 }, signed))).toMatchObject({
        _tag: "Short",
      });
      expect(yield* Effect.flip(api.GiveOwn({ to, by: 1 }))).toMatchObject({ _tag: "Unsigned" });
      // A sender with no session provides the context itself.
      expect(yield* call(`/give-own/${to}?to=${from}&by=1`)).toEqual({
        accepted: 2,
        commits: [
          { stream: `Counter/${from}`, version: 3 },
          { stream: `Counter/${to}`, version: 2 },
        ],
      });
      expect(yield* call(`/counter/${from}`)).toEqual({ total: 3 });
      expect(yield* call(`/counter/${to}`)).toEqual({ total: 2 });
    }).pipe(Effect.scoped),
    options,
  );

  test(
    "a view applies every event once, in order",
    Effect.gen(function* () {
      const id = fresh("view");
      for (const by of [1, 2, 3]) yield* call(`/increment/${id}?by=${by}`);
      const total = yield* eventually<{ total: number; increments: number }>(
        `/total/${id}`,
        (view) => view.increments >= 3,
      );
      expect(total).toEqual({ total: 6, increments: 3 });
    }),
    options,
  );

  test(
    "caughtUp waits for a projection fed by a view",
    Effect.gen(function* () {
      const id = fresh("record");
      // The route reads the projection's stream right after caughtUp: each
      // total is there only if caughtUp waited for the view, then for the
      // projection, which takes a second over each batch.
      expect(yield* call(`/record/${id}?by=2`)).toEqual([2]);
      expect(yield* call(`/record/${id}?by=3`)).toEqual([2, 5]);
    }),
    options,
  );

  // A backlog of BACKLOG_INPUTS seconds: longer than a host keeps background
  // work alive with nothing else arriving. Minutes long, so not with --fast.
  if (!process.env.FAST && !unsupported.includes("backlog")) {
    test(
      "a projection's backlog drains to the end with nothing else arriving",
      Effect.gen(function* () {
        const run = fresh("backlog");
        const counters = Array.from({ length: BACKLOG_INPUTS }, (_, n) => `${run}.${n}`);
        yield* Effect.forEach(counters, (counter) => call(`/increment/${counter}`), {
          concurrency: 10,
          discard: true,
        });
        // Nothing else is sent: the key must finish on its own.
        const handled = yield* call<ReadonlyArray<string>>(`/drained/${run}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (handled) => new Set(handled).size === BACKLOG_INPUTS,
            times: 48,
          }),
        );
        expect(new Set(handled).size).toBe(BACKLOG_INPUTS);
      }),
      { ...options, timeout: 360_000 },
    );
  }

  test(
    "a policy starts a saga, and its step commits once when it runs again",
    Effect.gen(function* () {
      const id = fresh("saga");
      yield* call(`/increment/${id}?by=7`);
      // One run per counter: a second increment starts nothing new.
      yield* call(`/increment/${id}?by=1`);
      const echo = yield* eventually<{ total: number }>(`/echo/${id}`, (e) => e.total > 0);
      expect(echo).toEqual({ total: 7 });
      // The step's second attempt sent the same command: it never commits again.
      yield* Effect.sleep("3 seconds");
      expect(yield* call(`/echo/${id}`)).toEqual({ total: 7 });
    }),
    options,
  );

  test(
    "an import appends history once, which views and projections apply and policies ignore",
    Effect.gen(function* () {
      const id = fresh("import");
      // History from another system, committed at its own times.
      const at = Date.parse("2020-01-01T00:00:00Z");
      type Imported = { version: number; rejected?: string; index?: number };
      expect(yield* call<Imported>(`/import/${id}?n=3&id=a&at=${at}`)).toEqual({ version: 3 });
      // A retried import commits nothing and answers its first receipt.
      expect(yield* call<Imported>(`/import/${id}?n=3&id=a&at=${at}`)).toEqual({ version: 3 });
      // Another import into an instance with events is refused.
      expect(yield* call<Imported>(`/import/${id}?n=3&id=b`)).toEqual({
        rejected: "UnexpectedVersion",
        version: 3,
      });
      // The next batch continues from the last.
      expect(yield* call<Imported>(`/import/${id}?n=2&id=c&expected=3&at=${at + 3}`)).toEqual({
        version: 5,
      });
      // Times only go forward: from the instance's latest event, within a batch, up to now.
      const refused = (index: number) => ({ rejected: "ImportOutOfOrder", index });
      expect(yield* call(`/import/${id}?n=2&id=d&expected=5&at=${at}`)).toEqual(refused(0));
      expect(yield* call(`/import/${id}?n=2&id=e&expected=5&at=${at + 9}&step=-1`)).toEqual(
        refused(1),
      );
      const future = Date.parse("2100-01-01T00:00:00Z");
      expect(yield* call(`/import/${id}?n=1&id=f&expected=5&at=${future}`)).toEqual(refused(0));
      expect(yield* call(`/counter/${id}`)).toEqual({ total: 5 });
      const times = yield* eventually<{ first: number; last: number }>(
        `/times/${id}`,
        (view) => view.last === at + 4,
      );
      expect(times).toEqual({ first: at, last: at + 4 });
      // A live command after it: the projection has every imported total, then the new one.
      expect(yield* call(`/record/${id}?by=7`)).toEqual([1, 2, 3, 4, 5, 12]);
      // The policy reacts to the live command alone: the saga mirrors 7, not an imported 1.
      const echo = yield* eventually<{ total: number }>(`/echo/${id}`, (e) => e.total > 0);
      expect(echo).toEqual({ total: 7 });
    }),
    options,
  );

  test(
    "an import of 200 events commits them at once",
    Effect.gen(function* () {
      const id = fresh("bulk");
      expect(yield* call(`/import/${id}?on=echo&n=200`)).toEqual({ version: 200 });
      expect(yield* call(`/echo/${id}`)).toEqual({ total: 200 });
    }),
    options,
  );

  test(
    "a scheduled command runs when it is due",
    Effect.gen(function* () {
      const id = fresh("expire");
      expect(yield* call(`/place/${id}`)).toEqual({ status: "held" });
      const hold = yield* eventually<{ status: string }>(
        `/hold/${id}`,
        (h) => h.status === "expired",
      );
      expect(hold).toEqual({ status: "expired" });
    }),
    options,
  );

  test(
    "a cancelled command never runs",
    Effect.gen(function* () {
      const id = fresh("release");
      yield* call(`/place/${id}`);
      expect(yield* call(`/release/${id}`)).toEqual({ status: "released" });
      // Past the hold's window, and the policy's delivery.
      yield* Effect.sleep("10 seconds");
      expect(yield* call(`/hold/${id}`)).toEqual({ status: "released" });
    }),
    options,
  );

  test(
    "a policy relays a command through 20 aggregate instances",
    Effect.gen(function* () {
      // Each hop's event makes a policy send a command to the next instance.
      // A platform that runs each hop inside the call that delivered the last
      // one nests deeper every hop, until the host refuses the call (#3627).
      const chain = fresh("relay");
      expect(yield* call(`/relay/${chain}?hops=20`)).toEqual({ passed: true });
      // 20 hops in turn: about 1.5s each on a live platform.
      const last = yield* eventually<{ passed: boolean }>(
        `/hop/${chain}-0`,
        (hop) => hop.passed,
        within * 2,
      );
      expect(last).toEqual({ passed: true });
    }),
    options,
  );
};

export interface RebuildOptions extends Omit<ConformanceOptions, "within"> {
  /**
   * Deploy the front over `ConformanceLive` (0) or `ConformanceLiveV1` (1),
   * and wait until it serves.
   */
  readonly deploy: (version: 0 | 1) => Effect.Effect<void, any, any>;
}

/**
 * A projection rebuilt by a version bump, writing a stream it wrote before:
 * every entry is kept, none is appended twice, and what happens after the
 * bump is appended. A view the bump adds is backfilled from every counter
 * that recorded events before it, and a projection it adds over a view's
 * entries gets every entry, though their seqs and times disagree. The case
 * redeploys the front, so it runs alone and last.
 */
export const rebuild = ({ test, url, kind, deploy }: RebuildOptions) => {
  const call = <T>(path: string) => Effect.flatMap(url, (base) => get<T>(base, path));
  /** Increment a counter of the run, and read the run's tallies once they have it. */
  const tally = (counter: string, by: number) =>
    call<ReadonlyArray<number>>(`/tally/${counter}?by=${by}`);

  type Replay = { readonly total: number; readonly increments: number };
  /** Read the view version 1 adds for a counter, until it holds `expected` or time is up. */
  const replay = (counter: string, expected: Replay) =>
    call<Replay>(`/replay/${counter}`).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (view) => view.total === expected.total && view.increments === expected.increments,
        times: 90,
      }),
    );

  type Logged = ReadonlyArray<{ readonly counter: string; readonly at: number }>;
  /** Read an order run's log until it has `n` entries, or time is up. */
  const orderLog = (order: string, n: number) =>
    call<Logged>(`/order-log/${order}`).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (entries) => entries.length >= n,
        times: 60,
      }),
    );

  test(
    "a version bump rebuilds a projection, keeping its stream, and backfills a view it adds",
    Effect.gen(function* () {
      yield* deploy(0);
      const run = fresh("rebuild");
      // Version 0 tallies increments and what a decision takes: three inputs.
      expect(yield* call(`/increment/${run}~a?by=5`)).toMatchObject({ accepted: 5 });
      expect(yield* call(`/give/${run}~a?to=${run}~b&by=2`)).toMatchObject({ accepted: 3 });
      expect(yield* tally(`${run}~a`, 1)).toEqual([5, -2, 1]);

      // An order run's log, one key fed by two counters: the later event is entry 1,
      // the earlier entry 2. A key's seqs and its entries' times disagree.
      const order = fresh("order");
      const at = yield* Clock.currentTimeMillis;
      expect(yield* call(`/import/${order}.late?at=${at - 1_000}`)).toEqual({ version: 1 });
      expect(yield* orderLog(order, 1)).toHaveLength(1);
      expect(yield* call(`/import/${order}.early?at=${at - 60_000}`)).toEqual({ version: 1 });
      const logged = yield* orderLog(order, 2);
      expect(logged.map((entry) => entry.counter)).toEqual([`${order}.late`, `${order}.early`]);
      expect(logged[1]!.at).toBeLessThan(logged[0]!.at);

      // Version 1 tallies increments alone, rebuilt from the history: two inputs replayed.
      yield* deploy(1);
      expect(
        yield* call<number>("/generation").pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (generation) => generation === 1,
            times: 90,
          }),
        ),
      ).toBe(1);
      // A counter of the same run that is new to this version.
      expect(yield* tally(`${run}~c`, 3)).toEqual([5, -2, 1, 3]);
      // The replay appends nothing again; the increments after the bump are appended.
      expect(yield* tally(`${run}~c`, 4)).toEqual([5, -2, 1, 3, 4]);

      // The view version 1 adds holds what the counters recorded under version 0.
      expect(yield* replay(`${run}~a`, { total: 4, increments: 2 })).toEqual({
        total: 4,
        increments: 2,
      });
      expect(yield* replay(`${run}~b`, { total: 2, increments: 0 })).toEqual({
        total: 2,
        increments: 0,
      });
      expect(yield* replay(`${run}~c`, { total: 7, increments: 2 })).toEqual({
        total: 7,
        increments: 2,
      });

      // The projection version 1 adds over the order log takes both entries, in seq order.
      expect(
        yield* call<ReadonlyArray<string>>(`/ordered/${order}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (handled) => handled.length >= 2,
            times: 30,
          }),
        ),
      ).toEqual([`${order}.late`, `${order}.early`]);
    }),
    { timeout: 900_000, tags: [kind], exclusive: true },
  );
};
