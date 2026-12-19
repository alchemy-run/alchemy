/**
 * The cases every platform that hosts a process must pass, driven over HTTP
 * against a deployed front that serves `desk.ts`'s routes.
 */
import type { SessionEvent } from "@alchemy.run/ai/Session";
import * as SessionClient from "@alchemy.run/ai/SessionClient";
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { SLOWLY } from "./desk.ts";

type TestFn = (
  name: string,
  effect: Effect.Effect<void, any, any>,
  options?: { readonly timeout?: number; readonly tags?: ReadonlyArray<string> },
) => void;

export interface HostedOptions {
  readonly test: TestFn;
  /** The front's base URL, once it is deployed. */
  readonly url: Effect.Effect<string, any, any>;
  /** How long one case may take. */
  readonly timeout?: number;
}

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

const get = <T>(base: string, path: string) =>
  Effect.gen(function* () {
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
export const waitForReady = (url: string) =>
  get<unknown>(url, "/ready").pipe(
    Effect.catch(() => Effect.fail("not ready")),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
    Effect.ignore,
  );

interface Session {
  readonly status: "idle" | "working";
  readonly queued: ReadonlyArray<unknown>;
  readonly items: ReadonlyArray<{
    readonly seq: number;
    readonly item: { readonly type: string; readonly text?: string };
  }>;
}

/** What a reader of one slow turn of the session `key` must have seen, however it read it. */
const expectSlowTurn = (key: string, events: ReadonlyArray<SessionEvent>) => {
  // Where the session stood when the reader arrived comes first: idle, or
  // already working where the session was sent its message before the
  // reader's object had it.
  expect(events[0]?.type).toBe("status");
  // It answered: the turn ended.
  expect(events.at(-1)).toEqual({
    type: "status",
    status: "idle",
    queued: [],
    stopReason: "end_turn",
  });
  // The answer was shown before it was stored, then taken back once it was.
  // A reader that arrives while nothing is in flight is told so first.
  const live = events
    .flatMap((event) => (event.type === "live" ? [event] : []))
    .filter((event, index) => index > 0 || event.text !== "");
  expect(live).toEqual([
    { type: "live", text: `Closing ${key}`, tools: [] },
    { type: "live", text: "", tools: [] },
  ]);
  const items = events.flatMap((event) => (event.type === "item" ? [event.item] : []));
  expect(items).toEqual([
    { type: "user", text: SLOWLY },
    { type: "assistant", text: `Closed ${key}.`, toolCalls: [] },
  ]);
  // The draft comes before the answer's item, and `idle` after it.
  const answer = events.findIndex(
    (event) => event.type === "item" && event.item.type === "assistant",
  );
  expect(events.indexOf(live[0]!)).toBeLessThan(answer);
  expect(answer).toBeLessThan(events.length - 1);
};

export const hosted = ({ test, url, timeout = 120_000 }: HostedOptions) => {
  test(
    "a session's events are followed from outside it, with what it has not stored yet",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("follow");
      const following = yield* Effect.forkChild(get<Array<SessionEvent>>(base, `/events/${key}`));
      // The follower is reading before the session is sent anything.
      yield* Effect.sleep("2 seconds");
      yield* get(base, `/send/${key}?text=${SLOWLY}`);
      expectSlowTurn(key, yield* Fiber.join(following));
      // What it had not stored is read with where it stands, too.
      expect((yield* get<Session>(base, `/session/${key}`)).status).toBe("idle");
    }),
    { timeout, tags: ["local"] },
  );

  test(
    "a front end follows a session over a socket pushed from the session's object",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("socket");
      let worked = false;
      const events = yield* Effect.scoped(
        Effect.gen(function* () {
          const chat = yield* SessionClient.connect(`${base}/socket/${key}`);
          const reading = yield* chat.events.pipe(
            Stream.takeUntil((event) => {
              if (event.type !== "status") return false;
              if (event.status === "working") worked = true;
              return worked && event.status === "idle";
            }),
            Stream.runCollect,
            Effect.forkChild,
          );
          // Through the socket: the session's object is asked by its front end.
          yield* chat.send(SLOWLY);
          return Array.from(yield* Fiber.join(reading));
        }),
      );
      expectSlowTurn(key, events);

      // One that connects after the turn, from the first item, is sent only the answer.
      const late = yield* Effect.scoped(
        Effect.flatMap(SessionClient.connect(`${base}/socket/${key}`, { after: 1 }), (chat) =>
          chat.events.pipe(Stream.take(2), Stream.runCollect),
        ),
      );
      expect(Array.from(late)).toEqual([
        { type: "status", status: "idle", queued: [], stopReason: "end_turn" },
        {
          type: "item",
          seq: 2,
          item: { type: "assistant", text: `Closed ${key}.`, toolCalls: [] },
        },
      ]);
    }),
    { timeout, tags: ["local"] },
  );

  test(
    "a caller asks a session, which runs in an instance of its own and answers",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("ask");
      const asked = yield* get<{ answer: string }>(base, `/ask/${key}?text=hello`);
      expect(asked.answer).toBe(`Closed ${key}.`);
      // The session's command went from its instance to the model's.
      expect(yield* get(base, `/ticket/${key}`)).toEqual({ open: false, closedBy: "helper:hello" });
    }),
    { timeout, tags: ["local"] },
  );

  test(
    "a model's policy hands a session work, and the session reports with a command",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("open");
      yield* get(base, `/open/${key}?subject=printer`);
      const ticket = yield* get<{ open: boolean; closedBy: string | null }>(
        base,
        `/ticket/${key}`,
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("500 millis"),
          until: (ticket) => ticket.closedBy !== null,
          times: 60,
        }),
      );
      expect(ticket).toEqual({ open: false, closedBy: "helper:printer" });
    }),
    { timeout, tags: ["local"] },
  );

  test(
    "where a session stands and its transcript are read from outside it, each key its own",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("read");
      // A session nobody sent anything is idle, with nothing stored.
      expect(yield* get<Session>(base, `/session/${key}`)).toEqual({
        status: "idle",
        queued: [],
        items: [],
      });
      yield* get(base, `/ask/${key}?text=one`);
      yield* get(base, `/ask/${key}?text=two`);
      const session = yield* get<Session>(base, `/session/${key}`);
      expect(session.status).toBe("idle");
      expect(session.items.map(({ item }) => item.text)).toEqual([
        "one",
        `Closed ${key}.`,
        "two",
        `Closed ${key}.`,
      ]);
      // Another key's session has none of it.
      expect((yield* get<Session>(base, `/session/${fresh("other")}`)).items).toEqual([]);
    }),
    { timeout, tags: ["local"] },
  );

  test(
    "a caller deletes a session: its object forgets it, and the key starts over",
    Effect.gen(function* () {
      const base = yield* url;
      const key = fresh("delete");
      const other = fresh("keep");
      yield* get(base, `/ask/${key}?text=one`);
      yield* get(base, `/ask/${other}?text=one`);
      expect((yield* get<Session>(base, `/session/${key}`)).items).toHaveLength(2);

      yield* get(base, `/delete/${key}`);
      // Read back from the object that held it: nothing is stored for the key.
      expect(yield* get<Session>(base, `/session/${key}`)).toEqual({
        status: "idle",
        queued: [],
        items: [],
      });
      // Another key's object keeps its own.
      expect((yield* get<Session>(base, `/session/${other}`)).items).toHaveLength(2);

      // Deleting it again, or a key nobody used, does nothing.
      yield* get(base, `/delete/${key}`);
      yield* get(base, `/delete/${fresh("nobody")}`);

      yield* get(base, `/ask/${key}?text=two`);
      const again = yield* get<Session>(base, `/session/${key}`);
      expect(again.items.map(({ item }) => item.text)).toEqual(["two", `Closed ${key}.`]);
    }),
    { timeout, tags: ["local"] },
  );
};
