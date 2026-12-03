import type { SessionEntry, SessionEvent, SessionState } from "@alchemy.run/ai/Session";
import * as SessionClient from "@alchemy.run/ai/SessionClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import LiveWorker from "./fixtures/live/Worker.ts";

const providers = Cloudflare.providers();

// The Worker and its sessions' Durable Objects run in local workerd.
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

const Stack = Alchemy.Stack(
  "ProcessLiveStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* LiveWorker;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 180_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:cloudflare", "provider:pi", "local"];

const get = <T>(path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${url}${path}`);
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return (yield* response.json) as T;
  });

/** The local Worker serves a moment after it deploys. */
const ready = get("/ready").pipe(
  Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
);

interface Read {
  readonly state: SessionState;
  readonly items: ReadonlyArray<SessionEntry>;
}

const texts = (items: ReadonlyArray<SessionEntry>) =>
  items.flatMap(({ item }) => (item.type === "assistant" ? [item.text] : []));

/** A turn's events, up to the `idle` that follows its work. */
const turn = <E, R>(events: Stream.Stream<SessionEvent, E, R>) => {
  let worked = false;
  return events.pipe(
    Stream.takeUntil((event) => {
      if (event.type !== "status") return false;
      if (event.status === "working") worked = true;
      return worked && event.status === "idle";
    }),
    Stream.runCollect,
    Effect.map((events) => Array.from(events)),
  );
};

/** What every reader of the fixture's one turn must have seen, however it read it. */
const expectTurn = (events: ReadonlyArray<SessionEvent>) => {
  // The status comes first, and the turn ends idle.
  expect(events[0]?.type).toBe("status");
  expect(events.at(-1)).toEqual({ type: "status", status: "idle", queued: [] });

  const live = events.flatMap((event) => (event.type === "live" ? [event] : []));
  // The answer was shown before it was whole, and the tool while it ran.
  expect(live.map((event) => event.text)).toContain("Looking");
  expect(live.map((event) => event.text)).toContain("It took");
  // A running tool is shown with what it was called with.
  expect(
    live.flatMap((event) =>
      event.tools.flatMap((tool) =>
        tool.name === "wait" && tool.status === "running" ? [tool.input] : [],
      ),
    ),
  ).toContainEqual({ millis: 1500 });
  // The last one says nothing is in flight: the answer is an item by then.
  expect(live.at(-1)).toEqual({ type: "live", text: "", tools: [] });

  const items = events.flatMap((event) => (event.type === "item" ? [event] : []));
  expect(items.map((event) => event.item.type)).toEqual(["user", "assistant", "tool", "assistant"]);
  expect(texts(items)).toEqual(["Looking it up.", "It took a while."]);
  const seqs = items.map((event) => event.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  // `idle` is reported after the answer it ends on.
  expect(events.indexOf(items.at(-1)!)).toBeLessThan(events.length - 1);
};

test(
  "a caller outside a session's object reads the answer so far and the tool that is running",
  Effect.gen(function* () {
    yield* ready;
    expect(yield* get<Read>("/state/polled")).toEqual({
      state: { status: "idle", queued: [] },
      items: [],
    });

    yield* get("/send/polled");
    const reads: Array<Read> = [];
    yield* get<Read>("/state/polled").pipe(
      Effect.tap((read) => Effect.sync(() => void reads.push(read))),
      Effect.repeat({
        schedule: Schedule.spaced("150 millis"),
        until: (read) => read.state.status === "idle" && read.items.length > 0,
        times: 100,
      }),
    );

    // While the model paused, half of what it wrote was there to read.
    const drafts = reads.flatMap((read) => (read.state.live === undefined ? [] : [read.state]));
    expect(drafts.every((state) => state.status === "working")).toBe(true);
    expect(drafts.map((state) => state.live?.text)).toContain("Looking");
    expect(drafts.map((state) => state.live?.text)).toContain("It took");
    // A draft is not stored: no item holds half an answer.
    expect(reads.flatMap((read) => texts(read.items))).not.toContain("Looking");
    // The tool was seen running, before its result was stored.
    const running = reads.find((read) =>
      read.state.live?.tools.some((tool) => tool.name === "wait" && tool.status === "running"),
    );
    expect(running).toBeDefined();
    expect(running!.items.some(({ item }) => item.type === "tool")).toBe(false);

    const settled = reads.at(-1)!;
    expect(settled.state).toEqual({ status: "idle", queued: [] });
    expect(texts(settled.items)).toEqual(["Looking it up.", "It took a while."]);
  }),
  { tags, timeout: 120_000 },
);

test(
  "a session's events are followed from outside its object",
  Effect.gen(function* () {
    yield* ready;
    // Following first: the session is idle, and its first message is reported too.
    const following = yield* Effect.forkChild(get<Array<SessionEvent>>("/events/followed"));
    yield* Effect.sleep("500 millis");
    yield* get("/send/followed");
    expectTurn(yield* Fiber.join(following));
  }),
  { tags, timeout: 120_000 },
);

test(
  "a front end follows a session over a socket its object holds, and sends through it",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/socket/served`);
        const reading = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Look it up.", { requestId: "first" });
        return yield* Fiber.join(reading);
      }),
    );
    expectTurn(events);

    // A second front end joins after the turn: it is sent where the session stands and every item.
    const last = events.findLast((event) => event.type === "item")!;
    const late = yield* Effect.scoped(
      Effect.flatMap(SessionClient.connect(`${url}/watch/served`), (chat) =>
        chat.events.pipe(Stream.take(6), Stream.runCollect),
      ),
    );
    // Nothing is in flight: it is told so, and would drop a draft it had kept.
    expect(Array.from(late).map((event) => event.type)).toEqual([
      "status",
      "item",
      "item",
      "item",
      "item",
      "live",
    ]);
    expect(Array.from(late).at(-1)).toEqual({ type: "live", text: "", tools: [] });

    // One that reconnects with the last item it has is sent the status and that nothing is in flight.
    const resumed = yield* Effect.scoped(
      Effect.flatMap(
        SessionClient.connect(`${url}/watch/served`, {
          after: last.type === "item" ? last.seq : 0,
        }),
        (chat) =>
          chat.events.pipe(
            Stream.take(3),
            Stream.runCollect,
            Effect.timeoutOption("2 seconds"),
            Effect.map((events) => events),
          ),
      ),
    );
    // Nothing follows those two within the wait: there was nothing new to send.
    expect(resumed._tag).toBe("None");
  }),
  { tags, timeout: 120_000 },
);

test(
  "a socket that may only read is refused what it asks",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const refused = yield* Effect.scoped(
      Effect.flatMap(SessionClient.connect(`${url}/watch/readonly`), (chat) =>
        Effect.flip(chat.send("Look it up.")),
      ),
    );
    expect(refused).toEqual(
      new SessionClient.SessionRequestFailed({ message: "This socket may not send." }),
    );
    // Nothing reached the session.
    expect(yield* get<Read>("/state/readonly")).toEqual({
      state: { status: "idle", queued: [] },
      items: [],
    });
  }),
  { tags, timeout: 60_000 },
);

/** When the instance that ran a turn's tool was built. */
const builtOf = (events: ReadonlyArray<SessionEvent>) => {
  const output = events.flatMap((event) =>
    event.type === "item" && event.item.type === "tool" ? [event.item.output] : [],
  )[0];
  return Number(/"built":\s*(\d+)/.exec(output ?? "")?.[1]);
};

test(
  "a session's object hibernates while a front end's socket stays open, and wakes to push the next turn",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const [first, second] = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/socket/slept`);
        const reading = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Look it up.", { requestId: "first" });
        const first = yield* Fiber.join(reading);
        // Idle, with the socket open: long enough for the object to be put to sleep.
        yield* Effect.sleep("20 seconds");
        const again = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Look it up again.", { requestId: "second" });
        return [first, yield* Fiber.join(again)] as const;
      }),
    );
    expect(Number.isFinite(builtOf(first))).toBe(true);
    // The second turn ran in an instance built after the first one's: the object slept.
    expect(builtOf(second)).toBeGreaterThan(builtOf(first));
    // The socket outlived it, and was pushed the whole second turn.
    expect(second.at(-1)).toEqual({ type: "status", status: "idle", queued: [] });
    expect(second.flatMap((event) => (event.type === "item" ? [event.item.type] : []))).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
  }),
  { tags, timeout: 180_000 },
);

test(
  "a front end that is refused again and again stops asking",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const attempts: Array<number> = [];
    // No route serves a socket here: every upgrade is refused.
    const closed = yield* SessionClient.events(`${url}/ready`, {
      reconnect: (_closed, attempt) => {
        attempts.push(attempt);
        return attempt < 3 ? "50 millis" : undefined;
      },
    }).pipe(Stream.runDrain, Effect.flip);
    expect(closed._tag).toBe("SessionSocketClosed");
    expect(attempts).toEqual([1, 2, 3]);
  }),
  { tags, timeout: 60_000 },
);
