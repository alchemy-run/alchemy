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

/** How a turn that answered ends. */
const ANSWERED: SessionEvent = {
  type: "status",
  status: "idle",
  queued: [],
  stopReason: "end_turn",
};

/** What every reader of the fixture's one turn must have seen, however it read it. */
const expectTurn = (events: ReadonlyArray<SessionEvent>) => {
  // The status comes first, and the turn ends idle.
  expect(events[0]?.type).toBe("status");
  expect(events.at(-1)).toMatchObject(ANSWERED);

  const live = events.flatMap((event) => (event.type === "live" ? [event] : []));
  // The answer was shown before it was whole, and the tool while it ran.
  expect(live.map((event) => event.text)).toContain("Looking");
  expect(live.map((event) => event.text)).toContain("It took");
  // A running tool is shown with what it was called with.
  expect(
    live.flatMap((event) =>
      event.tools.flatMap((tool) =>
        tool.name === "wait" && tool.status === "in_progress" ? [tool.input] : [],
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
      read.state.live?.tools.some((tool) => tool.name === "wait" && tool.status === "in_progress"),
    );
    expect(running).toBeDefined();
    expect(running!.items.some(({ item }) => item.type === "tool")).toBe(false);

    const settled = reads.at(-1)!;
    expect(settled.state).toMatchObject({ status: "idle", queued: [], stopReason: "end_turn" });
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
    expect(second.at(-1)).toMatchObject(ANSWERED);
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

/** The types of the events a socket is sent first, up to the `live` that ends them. */
const opening = (path: string, options?: SessionClient.ConnectOptions) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    return yield* Effect.scoped(
      Effect.flatMap(SessionClient.connect(`${url}${path}`, options), (chat) =>
        chat.events.pipe(
          Stream.takeUntil((event) => event.type === "live"),
          Stream.runCollect,
          Effect.map((events) => Array.from(events)),
        ),
      ),
    );
  });

/** Give the session `key` one whole turn, and wait for it to end. */
const worked = (key: string) =>
  Effect.gen(function* () {
    yield* get(`/send/${key}`);
    yield* get<Read>(`/state/${key}`).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (read) => read.state.status === "idle" && read.items.length === 4,
        times: 80,
      }),
    );
  });

test(
  "a turn the model fails says why, to a poll and to a reader that comes later",
  Effect.gen(function* () {
    yield* ready;
    yield* get("/send/refused?text=Refuse.");
    const read = yield* get<Read>("/state/refused").pipe(
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (read) => read.state.status === "idle" && read.state.stopReason !== undefined,
        times: 80,
      }),
    );
    expect(read.state.stopReason).toBe("error");
    expect(read.state.error).toContain("The model refused.");
    // Its message is stored, and no answer has a word in it.
    expect(read.items[0]?.item).toEqual({ type: "user", text: "Refuse." });
    expect(texts(read.items).join("")).toBe("");

    const late = yield* opening("/watch/refused");
    expect(late[0]).toEqual({
      type: "status",
      status: "idle",
      queued: [],
      stopReason: "error",
      error: read.state.error,
    });

    // The next turn answers: it ended its turn, with no error.
    yield* get("/send/refused?id=second");
    const answered = yield* get<Read>("/state/refused").pipe(
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (read) =>
          read.state.status === "idle" && texts(read.items).includes("It took a while."),
        times: 80,
      }),
    );
    expect(answered.state).toMatchObject({ status: "idle", queued: [], stopReason: "end_turn" });
  }),
  { tags, timeout: 120_000 },
);

test(
  "a request that is tried again is reported while the session waits to try",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/socket/overloaded`);
        const reading = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Overloaded.", { requestId: "first" });
        return yield* Fiber.join(reading);
      }),
    );
    const notices = events.flatMap((event) =>
      event.type === "live" && event.notice !== undefined ? [event.notice] : [],
    );
    expect(notices.length).toBeGreaterThan(0);
    expect(notices[0]!.title).toBe("Trying again");
    expect(notices[0]!.severity).toBe("warning");
    expect(notices[0]!.description).toContain("overloaded");
    // It gave up: the turn ends idle, in error.
    const last = events.at(-1);
    expect(last?.type === "status" ? last.stopReason : undefined).toBe("error");
    expect(last?.type === "status" ? last.error : undefined).toContain("overloaded");
    expect(events.findLast((event) => event.type === "live")).toEqual({
      type: "live",
      text: "",
      tools: [],
    });
  }),
  { tags, timeout: 180_000 },
);

test(
  "a socket starts from the end of a long session, by the route's choice or the page's",
  Effect.gen(function* () {
    yield* ready;
    yield* worked("long");
    const types = (events: ReadonlyArray<SessionEvent>) =>
      events.map((event) => (event.type === "item" ? event.item.type : event.type));

    // The route serves the last two items first.
    expect(types(yield* opening("/tail/long"))).toEqual(["status", "tool", "assistant", "live"]);
    // The page asks for the last one.
    expect(types(yield* opening("/watch/long", { tail: 1 }))).toEqual([
      "status",
      "assistant",
      "live",
    ]);
    // More than there is: every item.
    expect(types(yield* opening("/watch/long", { tail: 50 }))).toEqual([
      "status",
      "user",
      "assistant",
      "tool",
      "assistant",
      "live",
    ]);
    // A cursor wins over the tail: a page that comes back asks for what it missed.
    const all = yield* opening("/watch/long");
    const second = all.flatMap((event) => (event.type === "item" ? [event.seq] : []))[1]!;
    expect(types(yield* opening("/tail/long", { after: second }))).toEqual([
      "status",
      "tool",
      "assistant",
      "live",
    ]);
  }),
  { tags, timeout: 120_000 },
);

test(
  "a page of another origin is refused the socket",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    /** Whether a page of `origin` is given the socket, as a browser would ask for it. */
    const upgrade = (origin: string) =>
      Effect.callback<"served" | "refused">((resume) => {
        const socket = new WebSocket(`${url.replace(/^http/, "ws")}/guarded/origin`, {
          headers: { origin },
        } as never);
        socket.onopen = () => resume(Effect.succeed("served"));
        socket.onclose = () => resume(Effect.succeed("refused"));
        return Effect.sync(() => socket.close());
      });
    expect(yield* upgrade("https://evil.example.com")).toBe("refused");
    expect(yield* upgrade("https://app.example.com")).toBe("served");
    // No browser sent this one: it names no origin.
    const first = yield* opening("/guarded/origin");
    expect(first[0]?.type).toBe("status");
  }),
  { tags, timeout: 60_000 },
);

test(
  "a front end that joins late reads the whole transcript, and the one already there is sent none of it again",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const [early, late] = yield* Effect.scoped(
      Effect.gen(function* () {
        const first = yield* SessionClient.connect(`${url}/socket/shared`);
        const seen: Array<SessionEvent> = [];
        yield* first.events.pipe(
          Stream.runForEach((event) => Effect.sync(() => void seen.push(event))),
          Effect.forkScoped,
        );
        yield* first.send("Look it up.", { requestId: "first" });
        yield* Effect.sync(() => seen.at(-1)).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: (last) => last?.type === "status" && last.status === "idle" && seen.length > 4,
            times: 80,
          }),
        );
        const before = seen.length;
        const late = yield* opening("/watch/shared");
        // Long enough for anything sent again to arrive.
        yield* Effect.sleep("1 second");
        expect(seen.slice(before).filter((event) => event.type === "item")).toEqual([]);
        return [seen, late] as const;
      }),
    );
    const seqs = (events: ReadonlyArray<SessionEvent>) =>
      events.flatMap((event) => (event.type === "item" ? [event.seq] : []));
    expect(seqs(early)).toHaveLength(4);
    expect(late[0]?.type).toBe("status");
    expect(seqs(late)).toEqual(seqs(early));
    expect(late.at(-1)).toEqual({ type: "live", text: "", tools: [] });
  }),
  { tags, timeout: 120_000 },
);

/**
 * The Worker behind a proxy whose sockets a case can cut, as a network
 * would: a front end's socket closes, and the session's object knows nothing.
 */
const cuttable = (target: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      interface Held {
        readonly up: WebSocket;
        readonly waiting: Array<string>;
      }
      const open = new Set<Bun.ServerWebSocket<Held>>();
      const server = Bun.serve<Held>({
        port: 0,
        fetch: (request, server) => {
          const { pathname, search } = new URL(request.url);
          const up = new WebSocket(`${target.replace(/^http/, "ws")}${pathname}${search}`);
          return server.upgrade(request, { data: { up, waiting: [] } })
            ? undefined
            : new Response("Expected a WebSocket", { status: 426 });
        },
        websocket: {
          open: (socket) => {
            const { up, waiting } = socket.data;
            open.add(socket);
            up.onopen = () => {
              for (const message of waiting.splice(0)) up.send(message);
            };
            up.onmessage = (message) => void socket.send(String(message.data));
            up.onclose = () => socket.close();
          },
          message: (socket, message) => {
            const { up, waiting } = socket.data;
            if (up.readyState === 1) up.send(String(message));
            else waiting.push(String(message));
          },
          close: (socket) => {
            open.delete(socket);
            socket.data.up.close();
          },
        },
      });
      return {
        url: `http://localhost:${server.port}`,
        cut: () => {
          for (const socket of open) socket.close(1012, "cut");
        },
        stop: () => server.stop(true),
      };
    }),
    (proxy) => Effect.sync(() => void proxy.stop()),
  );

test(
  "a connection that reconnects carries on from the last item, and sends over the next socket",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const proxy = yield* cuttable(url);
        const closes: Array<number> = [];
        const chat = yield* SessionClient.connect(`${proxy.url}/socket/cut`, {
          reconnect: (closed) => {
            closes.push(closed.code);
            return "100 millis";
          },
        });
        const first = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Look it up.", { requestId: "first" });
        const before = yield* Fiber.join(first);

        yield* Effect.sync(() => proxy.cut());
        // The next socket says where the session stands: nothing was stored meanwhile.
        const back = yield* chat.events.pipe(
          Stream.takeUntil((event) => event.type === "live"),
          Stream.runCollect,
        );
        expect(Array.from(back).map((event) => event.type)).toEqual(["status", "live"]);
        expect(closes).toHaveLength(1);

        const second = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Look it up again.", { requestId: "second" });
        return [...before, ...(yield* Fiber.join(second))];
      }),
    );
    const seqs = events.flatMap((event) => (event.type === "item" ? [event.seq] : []));
    // Two turns of four items, each once and in order, over two sockets.
    expect(seqs).toHaveLength(8);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
  }),
  { tags, timeout: 120_000 },
);

test(
  "a connection that does not reconnect fails when its socket is cut",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const closed = yield* Effect.scoped(
      Effect.gen(function* () {
        const proxy = yield* cuttable(url);
        const chat = yield* SessionClient.connect(`${proxy.url}/watch/cut-once`);
        const reading = yield* Effect.forkChild(Effect.flip(Stream.runDrain(chat.events)));
        yield* Effect.sleep("500 millis");
        yield* Effect.sync(() => proxy.cut());
        return yield* Fiber.join(reading);
      }),
    );
    expect(closed._tag).toBe("SessionSocketClosed");
  }),
  { tags, timeout: 60_000 },
);

test(
  "a session that has to summarize its context first says so while it does",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/pack/full`);
        const first = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Note that the build is green.", { requestId: "first" });
        yield* Fiber.join(first);
        // Its model says the context is nearly full, and this does not fit beside it.
        const second = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send(`Note this log. ${"line ".repeat(20_000)}`, { requestId: "second" });
        return yield* Fiber.join(second);
      }),
    );
    const live = events.flatMap((event) => (event.type === "live" ? [event] : []));
    expect(live.some((event) => event.compaction?.status === "in_progress")).toBe(true);
    // Once the summary is stored nothing is in flight, and the turn answers.
    expect(live.at(-1)).toEqual({ type: "live", text: "", tools: [] });
    expect(events.at(-1)).toMatchObject(ANSWERED);
  }),
  { tags, timeout: 120_000 },
);

test(
  "a turn says when its model ran out of room for the answer, or would not answer",
  Effect.gen(function* () {
    yield* ready;
    const ended = (key: string, text: string) =>
      Effect.gen(function* () {
        yield* get(`/send/${key}?text=${encodeURIComponent(text)}`);
        return yield* get<Read>(`/state/${key}`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: (read) => read.state.status === "idle" && read.state.stopReason !== undefined,
            times: 80,
          }),
        );
      });
    const short = yield* ended("short", "Cut short.");
    expect(short.state.stopReason).toBe("max_tokens");
    // What it wrote before it ran out is stored.
    expect(texts(short.items)).toEqual(["It took"]);
    expect((yield* ended("declined", "Decline.")).state.stopReason).toBe("refusal");
  }),
  { tags, timeout: 120_000 },
);

test(
  "a session says how full its context is, once its model has said",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    expect((yield* get<SessionState>("/packed/usage")).usage).toBeUndefined();
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/pack/usage`);
        const reading = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Note that the build is green.", { requestId: "first" });
        return yield* Fiber.join(reading);
      }),
    );
    // The model's window is the default, and it said nearly all of it is used.
    const usage = { used: 120_001, size: 128_000 };
    expect(events.at(-1)).toEqual({ ...ANSWERED, usage });
    // It is said with the status from then on: a reader that comes later has it.
    expect((yield* get<SessionState>("/packed/usage")).usage).toEqual(usage);
  }),
  { tags, timeout: 120_000 },
);

test(
  "a turn whose context cannot be summarized ends in error, and says the compaction failed",
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const events = yield* Effect.scoped(
      Effect.gen(function* () {
        const chat = yield* SessionClient.connect(`${url}/pack/stuck`);
        const first = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send("Note this: Unsummarizable.", { requestId: "first" });
        yield* Fiber.join(first);
        const second = yield* Effect.forkChild(turn(chat.events));
        yield* chat.send(`Note this log. ${"line ".repeat(20_000)}`, { requestId: "second" });
        return yield* Fiber.join(second);
      }),
    );
    const compactions = events.flatMap((event) =>
      event.type === "live" && event.compaction !== undefined ? [event.compaction] : [],
    );
    expect(compactions.map((compaction) => compaction.status)).toEqual(["in_progress", "failed"]);
    expect(compactions[1]!.error).toContain("It cannot be summarized.");
    // Nothing is in flight once the turn has ended, and it ended in error.
    expect(events.findLast((event) => event.type === "live")).toEqual({
      type: "live",
      text: "",
      tools: [],
    });
    const last = events.at(-1);
    expect(last?.type === "status" ? last.stopReason : undefined).toBe("error");
    expect(last?.type === "status" ? last.error : undefined).toContain("Compaction failed");
  }),
  { tags, timeout: 120_000 },
);

for (const harness of ["pi", "opencode"] as const) {
  test(
    `what ${harness} asks to be cached reaches the model`,
    Effect.gen(function* () {
      yield* ready;
      const answers = yield* get<ReadonlyArray<string>>(`/breakpoints/${harness}?turns=2`);

      const marked = {
        anthropic: { cacheControl: { type: "ephemeral" } },
        bedrock: { cachePoint: { type: "default" } },
      };
      // The system prompt and the newest message, and not what came between them.
      expect(answers.map((answer) => JSON.parse(answer))).toEqual([
        [
          ["system", marked],
          ["user", marked],
        ],
        [["system", marked], ["user"], ["assistant"], ["user", marked]],
      ]);
    }),
    { tags: ["provider:cloudflare", `provider:${harness}`, "local"], timeout: 120_000 },
  );
}

test(
  "how a harness asks to be answered reaches the model",
  Effect.gen(function* () {
    yield* ready;
    const asked = { maxTokens: 20_000, toolChoice: "auto", strict: false, last: "user" };
    // The conversation's thinking level, and the most the model's Layer says an answer may have.
    expect(yield* get("/settings/pi")).toEqual({ ...asked, reasoning: "high" });
    expect(yield* get("/settings/build")).toEqual(asked);
    // The last step an agent may take: it is told to answer, and may call no tool.
    expect(yield* get("/settings/limited")).toEqual({ ...asked, toolChoice: "none" });
  }),
  { tags: ["provider:cloudflare", "provider:pi", "provider:opencode", "local"], timeout: 120_000 },
);
