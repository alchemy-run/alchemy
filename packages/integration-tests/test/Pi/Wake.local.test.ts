import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import WakeWorker, { type Fault, type Read } from "./fixtures/wake/Worker.ts";

const providers = Cloudflare.providers();

// The Worker and its Durable Objects run in local workerd, on their own SQLite and alarms.
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

const Stack = Alchemy.Stack(
  "PiWakeStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* WakeWorker;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 180_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:cloudflare", "provider:pi", "local"];

const get = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${url}${path}`);
    return { status: response.status, body: yield* response.text };
  });

const ok = (path: string) =>
  Effect.gen(function* () {
    const { status, body } = yield* get(path);
    if (status !== 200) return yield* Effect.fail(new Error(`${path} answered ${status}: ${body}`));
    return JSON.parse(body) as unknown;
  });

/** Read the object until `done`, or for 20 seconds. Reading leaves Pi asleep: only an alarm wakes it. */
const readUntil = (key: string, done: (read: Read) => boolean) =>
  Effect.map(ok(`/read/${key}`), (read) => read as Read).pipe(
    Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: done, times: 100 }),
  );

/** A conversation at rest, with no alarm left from creating it. */
const conversation = Effect.gen(function* () {
  const key = crypto.randomUUID();
  yield* ok("/ready").pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }));
  yield* ok(`/create/${key}`);
  expect((yield* readUntil(key, (read) => read.alarm === null)).alarm).toBeNull();
  return key;
});

const send = (key: string, fault: Fault) => get(`/send/${key}?fault=${fault}`);

test(
  "the object's other callbacks run between the slices of a long turn",
  Effect.gen(function* () {
    const key = yield* conversation;
    yield* ok(`/send/${key}`);
    yield* ok(`/tick/${key}`);
    const read = yield* readUntil(key, (read) => read.answers > 0 && read.ticked !== null);
    // It ran before the turn was over.
    expect(read).toMatchObject({ answers: 1, ticked: 0 });
  }),
  { timeout: 60_000, tags },
);

test(
  "an object evicted once Pi stored a message, before the wake for it, still answers",
  Effect.gen(function* () {
    const key = yield* conversation;
    expect((yield* send(key, "evicted")).status).toBe(500);
    expect((yield* readUntil(key, (read) => read.answers > 0)).answers).toBe(1);
  }),
  { timeout: 60_000, tags },
);

test(
  "a wake that comes while a message is being stored leaves another behind",
  Effect.gen(function* () {
    const key = yield* conversation;
    expect((yield* send(key, "raced")).status).toBe(500);
    expect((yield* readUntil(key, (read) => read.answers > 0)).answers).toBe(1);
  }),
  { timeout: 60_000, tags },
);

test(
  "a message whose wake cannot be stored is refused, and never runs",
  Effect.gen(function* () {
    const key = yield* conversation;
    const { status, body } = yield* send(key, "refused");
    expect(status).toBe(500);
    expect(body).toContain("storage unavailable");
    yield* Effect.sleep("4 seconds");
    expect((yield* readUntil(key, () => true)).answers).toBe(0);
  }),
  { timeout: 60_000, tags },
);

test(
  "a wake that cannot store the next one is delivered again",
  Effect.gen(function* () {
    const key = yield* conversation;
    expect((yield* send(key, "unrenewed")).status).toBe(200);
    yield* readUntil(key, (read) => read.refused);
    // The copy running the turn is lost, so only that wake can finish it.
    yield* ok(`/crash/${key}`);
    expect((yield* readUntil(key, (read) => read.answers > 0)).answers).toBe(1);
  }),
  { timeout: 60_000, tags },
);

test(
  "a turn schedules callbacks after the alarm that opened the harness is over",
  Effect.gen(function* () {
    const key = yield* conversation;
    yield* ok(`/schedule/${key}`);
    yield* ok(`/send/${key}`);
    // The next copy of the object is started by its alarm, which opens the harness.
    yield* ok(`/crash/${key}`);
    const read = yield* readUntil(key, (read) => read.answers > 0 && read.ticked !== null);
    expect(read).toMatchObject({ answers: 1 });
    expect(read.ticked).not.toBeNull();
  }),
  { timeout: 60_000, tags },
);
