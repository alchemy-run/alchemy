import * as SessionClient from "@alchemy.run/ai/SessionClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@alchemy.run/nanocode";
import { Split } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Alchemy from "alchemy";
import * as Namespace from "alchemy/Namespace";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { cuttable } from "../AI/fixtures/cuttable.ts";
import { requestWorker, waitUntilStable } from "../Cloudflare/Utils/WorkerRequest.ts";
import declared from "./fixtures/Declared.ts";
import * as HeldSandbox from "./fixtures/HeldSandbox.ts";
import { token as revisionToken } from "./fixtures/Revision.ts";
import RevisionOne from "./fixtures/RevisionOne.ts";
import RevisionTwo from "./fixtures/RevisionTwo.ts";
import { api, nativeTurn, serving } from "./fixtures/serving.ts";
import SplitProcess, { token, assistant } from "./fixtures/SplitProcess.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeSplit",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const { runner } = yield* Split("Agent", {
      main: new URL("./fixtures/SplitRunner.ts", import.meta.url).href,
      env: { TOKEN: token },
      workersDev: true,
    });
    yield* Cloudflare.Worker("Model", {
      main: new URL("./fixtures/ModelWorker.ts", import.meta.url).href,
      workersDev: false,
    });
    // An Agent and its clients find each other in the namespace they share.
    const { native, held, ledger, revised, client } = yield* Effect.gen(function* () {
      const native = yield* assistant;
      yield* declared.agent;
      const held = yield* HeldSandbox.default.agent;
      const ledger = yield* HeldSandbox.Ledger;
      const revised = yield* RevisionOne.agent;
      const client = yield* SplitProcess;
      return { native, held, ledger, revised, client };
    }).pipe(Namespace.push("Team"));
    return {
      url: runner.url.as<string>(),
      client: client.url.as<string>(),
      native: native.runner.url.as<string>(),
      revision: revised.runner.url.as<string>(),
      held: held.runner.url.as<string>(),
      ledger: { accountId: ledger.accountId, databaseId: ledger.databaseId },
    };
  }),
);
const deployed = beforeAll(
  Effect.andThen(destroy(stack), deploy(stack)).pipe(
    Effect.tap((out) => serving(out.url, out.client, out.native, out.revision, out.held)),
  ),
  { timeout: 180_000 },
);
afterAll(destroy(stack));

const turn = (session: string) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(`${session.replace(/^http/, "ws")}/socket`, {
      protocols: ["bearer", Redacted.value(token)],
    });
    const read = yield* Socket.readerString(socket);
    const writer = yield* socket.writer;
    yield* writer.write(
      JSON.stringify({
        type: "turn",
        request_id: "first",
        prompt: "Hello",
        provider: "claude",
        model: "claude-haiku-5-5",
        claude_orchestration: "direct",
      }),
    );
    for (;;) {
      for (const text of yield* read) {
        const frame = JSON.parse(text);
        if (frame.type === "turn") return frame;
      }
    }
  }).pipe(
    Effect.scoped,
    Effect.retry({
      while: (error) => error.reason._tag === "SocketOpenError",
      schedule: Schedule.spaced("1 second"),
      times: 6,
    }),
    Effect.timeout("20 seconds"),
    Effect.provide(Socket.layerWebSocketConstructorGlobal),
  );

test(
  "a session socket calls the runner over RPC and persists its turn for HTTP reads",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const session = new URL("/sessions/split", url).href;
    const report = HttpClientRequest.get(`${session}/turns/first`);
    expect((yield* requestWorker(report)).status).toBe(401);
    const authorized = HttpClientRequest.bearerToken(report, token);
    yield* waitUntilStable(
      "Nanocode cross-script session namespace",
      requestWorker(authorized).pipe(Effect.map((response) => response.status === 404)),
      { timeout: "20 seconds", consecutive: 2 },
    );
    const before = yield* requestWorker(authorized);
    expect({ status: before.status, body: yield* before.text }).toEqual({
      status: 404,
      body: JSON.stringify({ error: "request not found" }),
    });
    expect(yield* turn(session)).toMatchObject({ status: 200 });
    const result = yield* requestWorker(authorized);
    expect(result.status).toBe(200);
    expect(yield* result.json).toMatchObject({
      request_id: "first",
      status: "completed",
      ok: { message: "split-ok" },
    });
  }),
  { timeout: 90_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "AI.Process uses the native split runner for durable prompt replay and history",
  Effect.gen(function* () {
    const { client, url } = yield* deployed;
    const read = requestWorker(HttpClientRequest.get(client)).pipe(
      Effect.flatMap((response) => response.json),
      Effect.retry({ times: 4, schedule: Schedule.spaced("1 second") }),
    );
    const first = yield* read;
    expect(first).toMatchObject({
      text: "split-ok",
      items: [
        { seq: 1, item: { type: "user", text: "Hello" } },
        { seq: 2, item: { type: "assistant", text: "split-ok" } },
        { seq: 3, item: { type: "user", text: "Again" } },
        { seq: 4, item: { type: "assistant", text: "split-ok" } },
      ],
    });
    expect(yield* read).toEqual(first);
    const report = HttpClientRequest.get(
      url + "/sessions/SplitNotes%2Fprocess/turns/process-first",
    );
    // The runner reports a turn as running until its drive is cleaned up, after the answer.
    const result = yield* requestWorker(HttpClientRequest.bearerToken(report, token)).pipe(
      Effect.flatMap((response) => response.json),
      Effect.repeat({
        until: (body) => (body as { status: string }).status === "completed",
        schedule: Schedule.spaced("1 second"),
        times: 8,
      }),
    );
    expect(result).toMatchObject({ status: "completed", request_id: "process-first" });
  }),
  { timeout: 90_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a service-bound stream sees each new user item and interrupts the active turn",
  Effect.gen(function* () {
    const { client, url } = yield* deployed;
    const control = yield* requestWorker(HttpClientRequest.get(new URL("/control", client).href));
    const { turns, items } = (yield* control.json) as {
      turns: { items: { seq: number }[]; reason?: string }[];
      items: { seq: number; item: object }[];
    };
    const user = { type: "user", text: "hold-for-interrupt" };
    expect(turns).toMatchObject(
      [1, 2].map(() => ({
        state: { status: "working", queued: [] },
        outcome: "Failure",
        reason: expect.stringContaining("cancel"),
        items: [{ type: "item", item: user }],
      })),
    );
    const asked = items.filter(({ item }) => "text" in item && item.text === user.text);
    expect(turns.map((turn) => turn.items[0]!.seq)).toEqual(asked.map(({ seq }) => seq));
    const report = HttpClientRequest.bearerToken(
      HttpClientRequest.get(url + "/sessions/SplitNotes%2Fcontrol/turns/stop-me"),
      token,
    );
    const result = yield* requestWorker(report).pipe(
      Effect.flatMap((response) => response.json),
      Effect.repeat({
        until: (body) => (body as { status: string }).status === "cancelled",
        schedule: Schedule.spaced("1 second"),
        times: 8,
      }),
    );
    expect(result).toMatchObject({ status: "cancelled" });
  }),
  { timeout: 40000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "each turn of a session can be interrupted and followed by the next at once",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const response = yield* requestWorker(HttpClientRequest.get(client + "/stops"));
    expect(yield* response.json).toEqual({ reasons: Array(4).fill("cancelled"), sent: 4 });
  }),
  { timeout: 90_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "AI.SessionClient can send, follow and resume a split session with read-only permissions",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const rejected = yield* Effect.flip(
      Effect.gen(function* () {
        const denied = yield* SessionClient.connect(new URL("/unauthorized", client).href);
        yield* Stream.runDrain(denied.events);
      }),
    );
    expect(rejected).toMatchObject({
      _tag: "SessionSocketClosed",
      code: 1008,
      reason: "Session access denied",
    });
    const chat = yield* SessionClient.connect(new URL("/socket", client).href);
    yield* chat.send("Socket", { requestId: "socket-first" });
    const finished = yield* chat.events.pipe(
      Stream.filter((e) => e.type === "status" && e.stopReason === "end_turn"),
      Stream.runHead,
    );
    expect(finished).toMatchObject({ value: { status: "idle", usage: { size: 1000000 } } });
    const proxy = yield* cuttable(new URL(client).origin);
    const closes: number[] = [];
    const reader = yield* SessionClient.connect(proxy.url + "/watch", {
      tail: 1,
      reconnect: ({ code }) => {
        closes.push(code);
        return code === 1012 && closes.length === 1 ? "100 millis" : undefined;
      },
    });
    const latest = yield* reader.events.pipe(
      Stream.filter((e) => e.type === "item"),
      Stream.runHead,
    );
    expect(latest).toMatchObject({ value: { seq: 2, item: { text: "split-ok" } } });
    proxy.cut();
    yield* chat.send("Continue", { requestId: "socket-second" });
    const resumed = yield* reader.events.pipe(
      Stream.filter((e) => e.type === "item"),
      Stream.take(2),
      Stream.runCollect,
    );
    expect(closes).toEqual([1012]);
    expect(Array.from(resumed, (event) => event.seq)).toEqual([3, 4]);
    expect(yield* Effect.flip(reader.send("refused"))).toMatchObject({
      _tag: "SessionRequestFailed",
    });
  }).pipe(
    Effect.scoped,
    Effect.catchTag("SessionSocketClosed", ({ code, reason }) =>
      Effect.fail(new Error(`Split session socket closed (${code}): ${reason}`)),
    ),
  ),
  { timeout: 30000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "Agent sessions resolve request identity, persist model selection and atomically update state",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const result = yield* requestWorker(HttpClientRequest.get(client + "/state"));
    expect(yield* result.json).toEqual({
      full: ["hello", "split-ok", "again", "split-ok"],
      pages: [[1], [2, 3], [4]],
      count: 2,
      size: 200000,
      tags: ["AuthorizationError", "AuthorizationError", "ModelUnavailable"],
    });
  }),
  { timeout: 30000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a refused model change leaves the session usable, and a deleted key starts over",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const response = yield* requestWorker(HttpClientRequest.get(client + "/lifecycle"));
    expect(yield* response.json).toEqual({
      changed: "ModelUnavailable",
      before: 4,
      after: { items: [], status: "idle", queued: [] },
      reused: ["fresh", "split-ok"],
    });
  }),
  { timeout: 40000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

/** The deployment with held sandboxes, on an empty ledger. Its tests take turns, see `ledgered`. */
const heldSandboxes = Effect.gen(function* () {
  const { held, ledger } = yield* deployed;
  const queryDb = yield* d1.queryD1;
  const query = (sql: string) =>
    queryDb({ ...ledger, sql }).pipe(
      Effect.map(({ result }) =>
        (result[0]?.results ?? []).map((row) => (row as { event: string }).event),
      ),
    );
  yield* query("DROP TABLE IF EXISTS events");
  yield* query("CREATE TABLE events (id INTEGER PRIMARY KEY, event TEXT NOT NULL)");
  const events = query("SELECT event FROM events ORDER BY id");
  const bearer = HeldSandbox.token;
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    requestWorker(request.pipe(HttpClientRequest.bearerToken(bearer)));
  const url = (session: string) => `${held}/sessions/${encodeURIComponent(session)}`;
  return {
    events,
    until: (done: (seen: string[]) => boolean) =>
      events.pipe(Effect.repeat({ until: done, schedule: Schedule.spaced("1 second"), times: 10 })),
    write: (event: string) => query(`INSERT INTO events (event) VALUES ('${event}')`),
    turn: (session: string, request_id: string) =>
      Api.createTurn({
        session,
        provider: "claude",
        model: "held",
        request_id,
        prompt: "Run it.",
        claude_orchestration: "direct",
      }).pipe(
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }),
        api(held, bearer),
      ),
    remove: (session: string) => send(HttpClientRequest.delete(url(session))),
    state: (session: string, generation?: string) =>
      send(
        HttpClientRequest.post(url(session) + "/alchemy").pipe(
          HttpClientRequest.bodyJsonUnsafe({ op: "get", name: "count" }),
          HttpClientRequest.setHeaders(
            generation === undefined ? {} : { "alchemy-session-generation": generation },
          ),
        ),
      ),
  };
});
const ledgered = {
  timeout: 90_000,
  exclusive: "nanocode:sandbox-ledger",
  tags: ["provider:cloudflare", "provider:nanocode", "live"],
};

test.provider(
  "a sandbox still being opened when its session is deleted is removed",
  () =>
    Effect.gen(function* () {
      const { events, until, write, turn, remove } = yield* heldSandboxes;
      yield* turn("Held/late", "one");
      expect(yield* until((seen) => seen.length > 0)).toEqual(["opening"]);
      expect((yield* remove("Held/late")).status).toBe(204);
      expect(yield* events).toEqual(["opening", "removed"]);
      yield* write("release");
      expect(yield* until((seen) => seen.length === 5)).toEqual([
        "opening",
        "removed",
        "release",
        "created",
        "removed",
      ]);
    }),
  ledgered,
);

test.provider(
  "a delete that waits for its sandbox leaves the session that took its key meanwhile",
  () =>
    Effect.gen(function* () {
      const { until, write, turn, remove, state } = yield* heldSandboxes;
      const session = "Held/reused";
      const removals = (seen: string[]) => seen.filter((event) => event === "removed").length;
      yield* write("release");
      yield* write("hold");
      yield* turn(session, "one");
      expect(yield* until((seen) => seen.includes("command"))).toContain("command");
      const slow = yield* Effect.forkChild(remove(session));
      expect(removals(yield* until((seen) => removals(seen) === 1))).toBe(1);
      expect((yield* remove(session)).status).toBe(204);
      const next = yield* state(session);
      const { generation } = (yield* next.json) as { generation: string };
      expect(generation).toEqual(expect.any(String));
      yield* write("finish");
      expect((yield* Fiber.join(slow)).status).toBe(204);
      expect((yield* state(session, generation)).status).toBe(200);
    }),
  ledgered,
);

test(
  "a process continues a session a native client started, on that session's model",
  Effect.gen(function* () {
    const { client, native } = yield* deployed;
    expect(yield* nativeTurn(native, token, "Chat/native", "claude-sonnet-4-6")).toMatchObject({
      status: "completed",
    });
    const response = yield* requestWorker(HttpClientRequest.get(client + "/native"));
    expect(yield* response.json).toEqual({
      replies: ["split-ok", "split-ok"],
      changed: "ModelUnavailable",
      size: 200000,
    });
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a steer is taken while a turn runs, and refused once the session is idle",
  Effect.gen(function* () {
    const { native } = yield* deployed;
    const post = (session: string, body: object, path = "/turns") =>
      requestWorker(
        HttpClientRequest.post(`${native}/sessions/${encodeURIComponent(session)}${path}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      );
    const input = { provider: "claude", model: "claude-haiku-5-5" };
    const steer = (session: string) =>
      Effect.flatMap(
        post(session, { ...input, prompt: "late", request_id: "late", steer: true }),
        (response) =>
          Effect.map(response.json, (body) => ({ status: response.status, body: body as object })),
      );
    const refused = {
      status: 409,
      body: { error: expect.stringContaining("no running turn takes steering") },
    };
    expect(yield* nativeTurn(native, token, "Chat/settled", input.model)).toMatchObject({
      status: "completed",
    });
    expect(yield* steer("Chat/settled")).toMatchObject(refused);
    // The first turn of a session, and one that follows another.
    for (const session of ["Chat/held", "Chat/settled"]) {
      const held = { ...input, prompt: "hold-for-interrupt", request_id: "held" };
      expect((yield* post(session, held)).status).toBeLessThan(300);
      const taken = yield* steer(session).pipe(
        Effect.repeat({
          until: ({ status }) => status === 200,
          schedule: Schedule.spaced("500 millis"),
          times: 8,
        }),
      );
      expect(taken).toMatchObject({ status: 200, body: { status: "steered" } });
      expect((yield* post(session, {}, "/turns/held/cancel")).status).toBeLessThan(300);
    }
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a process continues a session whose native first turn named no model",
  Effect.gen(function* () {
    const { client, native } = yield* deployed;
    expect(yield* nativeTurn(native, token, "Chat/implicit", undefined)).toMatchObject({
      status: "completed",
    });
    const response = yield* requestWorker(HttpClientRequest.get(client + "/implicit"));
    expect(yield* response.json).toEqual({
      replies: ["split-ok", "split-ok"],
      changed: "ModelUnavailable",
    });
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "what is meant for a deleted session does not reach the one that has its key",
  Effect.gen(function* () {
    const { native } = yield* deployed;
    const session = native + "/sessions/Chat%2Freplaced";
    const held = (request: HttpClientRequest.HttpClientRequest, generation?: string) =>
      requestWorker(
        request.pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setHeaders(
            generation === undefined ? {} : { "alchemy-session-generation": generation },
          ),
        ),
      );
    const post = (path: string, body: object, generation?: string) =>
      held(
        HttpClientRequest.post(session + path).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
        generation,
      );
    const send = (body: object, generation?: string) => post("/alchemy", body, generation);
    // No turn ran, so the SDK has given neither session an id.
    const read = yield* (yield* send({ op: "get", name: "count" })).json;
    const { generation } = read as { generation: string };
    expect(generation).toEqual(expect.any(String));
    const swap = { op: "swap", name: "count", value: "1" };
    const removed = yield* requestWorker(
      HttpClientRequest.delete(session + "?reuse").pipe(HttpClientRequest.bearerToken(token)),
    );
    expect(removed.status).toBe(204);
    expect((yield* send(swap, generation)).status).toBe(410);
    const turn = {
      provider: "claude",
      model: "claude-haiku-5-5",
      prompt: "one",
      request_id: "one",
      claude_orchestration: "direct",
    };
    expect((yield* post("/turns", turn, generation)).status).toBe(410);
    expect((yield* post("/turns", { ...turn, steer: true }, generation)).status).toBe(410);
    expect((yield* post("/turns/one/cancel", {}, generation)).status).toBe(410);
    const events = HttpClientRequest.get(session + "/events");
    expect((yield* held(events, generation)).status).toBe(410);
    const again = HttpClientRequest.delete(session + "?reuse");
    expect((yield* held(again, generation)).status).toBe(410);
    const fresh = (yield* (yield* send({ op: "get", name: "count" })).json) as {
      generation: string;
    };
    expect(fresh).toEqual({ generation: expect.any(String) });
    expect(fresh).not.toEqual({ generation });
    expect(yield* (yield* send(swap, fresh.generation)).json).toEqual({ result: true, ...fresh });
    expect((yield* post("/turns", turn, fresh.generation)).status).toBeLessThan(300);
    const page = (yield* (yield* held(events, fresh.generation)).json) as { events: unknown[] };
    expect(page.events.length).toBeGreaterThan(0);
    expect((yield* held(again, generation)).status).toBe(410);
    expect((yield* send({ op: "get", name: "count" }, fresh.generation)).status).toBe(200);
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a socket sends nothing to the session that took its key",
  Effect.gen(function* () {
    const { client, native } = yield* deployed;
    const session = native + "/sessions/Chat%2Fmoved";
    const history = (query: string) =>
      requestWorker(
        HttpClientRequest.get(session + "/alchemy?history=1&completed=1&" + query).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      ).pipe(
        Effect.flatMap((response) => response.json),
        Effect.map(
          (page) =>
            page as { entries: unknown[]; next?: number; completed?: string[]; steers?: string[] },
        ),
      );
    const chat = yield* SessionClient.connect(new URL("/replaced-socket", client).href);
    yield* chat.send("Socket", { requestId: "early" });
    yield* chat.events.pipe(
      Stream.filter((e) => e.type === "status" && e.stopReason === "end_turn"),
      Stream.runHead,
    );
    // Only the last page lists the finished requests: a follower reads them once.
    const first = yield* history("take=1");
    expect(first.next).toEqual(expect.any(Number));
    expect(first).not.toHaveProperty("completed");
    const last = yield* history("take=1&after=" + first.next);
    expect(last.next).toBeUndefined();
    expect(last.completed).toHaveLength(1);
    expect(last.steers).toEqual([]);
    const removed = yield* requestWorker(
      HttpClientRequest.delete(session + "?reuse").pipe(HttpClientRequest.bearerToken(token)),
    );
    expect(removed.status).toBe(204);
    // The follower may still be reconnecting, or have closed the socket already.
    expect((yield* Effect.flip(chat.send("late", { requestId: "late" })))._tag).toMatch(
      /^Session(RequestFailed|SocketClosed)$/,
    );
    expect((yield* history("take=50")).entries).toEqual([]);
  }).pipe(Effect.scoped),
  { timeout: 60_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a follower ends with its session, and sees nothing of the next one on its key",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const response = yield* requestWorker(HttpClientRequest.get(client + "/followed"));
    expect(yield* response.json).toEqual({ seen: ["before", "split-ok"], cause: "SessionDeleted" });
  }),
  { timeout: 90_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a declared process continues a session whose native first turn chose no orchestration",
  Effect.gen(function* () {
    const { client, revision } = yield* deployed;
    const first = yield* nativeTurn(
      revision,
      revisionToken,
      "Revision/native",
      "claude-haiku-5-5",
      {},
    );
    expect(first).toMatchObject({ status: "completed" });
    const response = yield* requestWorker(HttpClientRequest.get(client + "/native-orchestration"));
    expect(yield* response.text).toBe("one");
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a session that was started exists before its first turn",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const response = yield* requestWorker(HttpClientRequest.get(client + "/started"));
    expect(yield* response.json).toEqual({ before: false, after: true });
  }),
  { timeout: 40000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test.provider(
  "a deploy that only rewords a process reaches its warm runner",
  (scratch) =>
    Effect.gen(function* () {
      yield* scratch.destroy();
      const program = (declared: typeof RevisionOne) =>
        Effect.gen(function* () {
          yield* Cloudflare.Worker("Model", {
            main: new URL("./fixtures/ModelWorker.ts", import.meta.url).href,
            workersDev: false,
          });
          const { runner } = yield* declared.agent;
          return { url: runner.url.as<string>(), version: runner.versionId };
        });
      const answer = (url: string, session: string) =>
        nativeTurn(url, revisionToken, "Revision/" + session, "claude-haiku-5-5").pipe(
          Effect.map(({ ok }) => (ok as { message?: string } | undefined)?.message),
        );
      const first = yield* scratch.deploy(program(RevisionOne));
      yield* serving(first.url);
      expect(yield* answer(first.url, "first")).toBe("one");
      const second = yield* scratch.deploy(program(RevisionTwo));
      expect(second.version).not.toBe(first.version);
      let attempt = 0;
      expect(
        yield* Effect.suspend(() => answer(second.url, "second-" + attempt++)).pipe(
          Effect.repeat({
            until: (text) => text === "two",
            schedule: Schedule.spaced("3 seconds"),
            times: 6,
          }),
        ),
      ).toBe("two");
      yield* scratch.destroy();
    }),
  { timeout: 120_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a declared process pins its owner and guards native model rounds and tools",
  Effect.gen(function* () {
    const { client } = yield* deployed;
    const response = yield* requestWorker(HttpClientRequest.get(client + "/declared"));
    expect(yield* response.json).toEqual({
      missing: "NotStarted",
      absent: { items: [], status: "idle", queued: [] },
      conflict: "HarnessError",
      reply: "verified",
      denied: "Failure",
      switched: "Failure",
      followed: "SessionDeleted",
      cleared: true,
    });
  }),
  { timeout: 40000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
