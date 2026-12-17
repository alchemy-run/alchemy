import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Convex from "@alchemy.run/convex";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ConvexEffectWorker from "./fixtures/effect-worker.ts";
import { AddMessage, ListMessages, Secret } from "./fixtures/effect/src/messages.ts";
import { EffectDeployment } from "./fixtures/resources.ts";
import { EFFECT_FIXTURE_DIR } from "./support.ts";

const providers = Layer.mergeAll(Convex.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

const Stack = Alchemy.Stack(
  "ConvexEffectStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const deployment = yield* EffectDeployment;
    yield* Convex.Functions("EffectFunctions", {
      deployment,
      rootDir: EFFECT_FIXTURE_DIR,
      env: { MESSAGE_PREFIX: "> " },
    });
    const worker = yield* ConvexEffectWorker;
    return { url: worker.url.as<string>(), convexUrl: deployment.url, siteUrl: deployment.siteUrl };
  }),
);

// A push bundles every function, and the local Worker boots workerd.
const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

type Reply = { value?: any; tag?: string; message?: string };

const get = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    return (yield* res.json) as Reply;
  });

const options = {
  tags: ["provider:convex", "provider:convex:functions", "live"],
  timeout: 120_000,
};

test(
  "a mutation inserts through its Layer and a query reads it back decoded",
  Effect.gen(function* () {
    const added = yield* get("/add?channel=general&body=hello");
    expect(added.tag).toBeUndefined();
    expect(typeof added.value).toBe("string");

    const { value } = yield* get("/list?channel=general");
    const message = value.find((row: { id: string }) => row.id === added.value);
    // The constructor read MESSAGE_PREFIX from the deployment's variables.
    expect(message.body).toBe("> hello");
    // sentAt is stored as a number and decoded back into a Date.
    expect(message.sentAtIsDate).toBe(true);

    const { value: found } = yield* get(`/get?id=${added.value}`);
    expect(found).toBe("Some");
  }),
  options,
);

test(
  "a declared failure reaches the caller as its typed error",
  Effect.gen(function* () {
    const { tag } = yield* get("/add?channel=&body=hello");
    expect(tag).toBe("EmptyChannel");
  }),
  options,
);

test(
  "a failed mutation discards what it wrote",
  Effect.gen(function* () {
    expect((yield* get("/add-then-fail?channel=rollback")).tag).toBe("EmptyChannel");
    expect((yield* get("/list?channel=rollback")).value).toEqual([]);
  }),
  options,
);

test(
  "a value that fails the table schema fails the call and stores nothing",
  Effect.gen(function* () {
    // The arguments allow any channel; the table allows 20 characters.
    const channel = "a-channel-name-that-is-too-long";
    const { tag, message } = yield* get(`/add?channel=${channel}&body=hello`);
    expect(tag).toBe("ConvexFunctionError");
    expect(message).toContain("SchemaError");
    const { value } = yield* get(`/list?channel=${channel}`);
    expect(value).toEqual([]);
  }),
  options,
);

test(
  "a scheduled mutation runs after the insert commits",
  Effect.gen(function* () {
    const added = yield* get("/add?channel=scheduled&body=later");
    const delivered = yield* get("/list?channel=scheduled").pipe(
      Effect.map(({ value }) => value.find((row: { id: string }) => row.id === added.value)),
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (row) => row?.delivered === true,
        times: 30,
      }),
    );
    expect(delivered.delivered).toBe(true);
  }),
  options,
);

test(
  "an action runs a query and a mutation",
  Effect.gen(function* () {
    yield* get("/add?channel=summary&body=one");
    yield* get("/add?channel=summary&body=two");
    const { value } = yield* get("/summarize?channel=summary");
    expect(value).toBe(2);
    const { value: rows } = yield* get("/list?channel=summary");
    expect(rows.map((row: { body: string }) => row.body)).toContain("> 2 messages");
  }),
  options,
);

test(
  "an anonymous caller has no identity",
  Effect.gen(function* () {
    expect((yield* get("/whoami")).value).toBeNull();
  }),
  options,
);

test(
  "a query that logs is still served from Convex's cache",
  Effect.gen(function* () {
    const { convexUrl } = yield* stack;
    const client = new ConvexHttpClient(convexUrl);
    const read = Effect.tryPromise(() => client.query(anyApi.messages!.logged!, {}));
    const first = yield* read;
    // A write the query doesn't read moves the snapshot on, but leaves the
    // cached result valid: only a re-run would see the newer snapshot.
    yield* Effect.tryPromise(() =>
      client.mutation(anyApi.extras!.addNote!, { text: "unrelated", embedding: [0, 1] }),
    );
    const second = yield* read;
    // Logging reads the clock. A query that reads Date.now() is never cached.
    expect(second).toBe(first);
  }),
  options,
);

test(
  "middleware gives the handler a service",
  Effect.gen(function* () {
    expect((yield* get("/call-path")).value).toBe("messages:callPath");
  }),
  options,
);

test(
  "middleware fails the call with its declared error, which the caller decodes",
  Effect.gen(function* () {
    expect((yield* get("/secret")).tag).toBe("NotSignedIn");
  }),
  options,
);

test(
  "a client calls functions by their declarations and decodes their failures",
  Effect.gen(function* () {
    const { convexUrl } = yield* stack;
    yield* Effect.gen(function* () {
      const convex = yield* Convex.Client;
      const id = yield* convex.mutation(AddMessage, { channel: "client", body: "hi" });
      const messages = yield* convex.query(ListMessages, { channel: "client" });
      const message = messages.find((row) => row._id === id);
      expect(message?.sentAt).toBeInstanceOf(Date);
      const empty = yield* convex
        .mutation(AddMessage, { channel: "", body: "hi" })
        .pipe(Effect.flip);
      expect(empty._tag).toBe("EmptyChannel");
      // A middleware's declared error decodes like the function's own.
      const anonymous = yield* convex.mutation(Secret, {}).pipe(Effect.flip);
      expect(anonymous._tag).toBe("NotSignedIn");
    }).pipe(Effect.provide(Convex.ClientHttp(convexUrl)));
  }),
  options,
);

test(
  "a subscription delivers a query's new result after a write",
  Effect.gen(function* () {
    const { convexUrl } = yield* stack;
    yield* Effect.gen(function* () {
      const convex = yield* Convex.Client;
      const live = yield* Convex.Subscriptions;
      const results = yield* live.subscribe(ListMessages, { channel: "live" }).pipe(
        Stream.tap((rows) =>
          rows.length === 0
            ? convex.mutation(AddMessage, { channel: "live", body: "pushed" })
            : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
      );
      expect(results.map((rows) => rows.map((row) => row.body))).toEqual([[], ["> pushed"]]);
    }).pipe(Effect.provide(Convex.ClientWebSocket(convexUrl)), Effect.scoped);
  }),
  options,
);

/** Calls the deployment's public functions directly, with Convex JSON values. */
const convex = Effect.gen(function* () {
  const { convexUrl } = yield* stack;
  const client = new ConvexHttpClient(convexUrl);
  const extras = anyApi.extras!;
  return {
    query: (name: string, args: Record<string, unknown> = {}) =>
      Effect.tryPromise(() => client.query(extras[name]!, args)),
    mutation: (name: string, args: Record<string, unknown> = {}) =>
      Effect.tryPromise(() => client.mutation(extras[name]!, args)),
    action: (name: string, args: Record<string, unknown> = {}) =>
      Effect.tryPromise(() => client.action(extras[name]!, args)),
  };
});

test(
  "text search and vector search find a note",
  Effect.gen(function* () {
    const c = yield* convex;
    const id = yield* c.mutation("addNote", { text: "zebra crossing", embedding: [0.9, 0.1] });
    yield* c.mutation("addNote", { text: "apple pie", embedding: [0.1, 0.9] });
    expect(yield* c.query("searchNotes", { text: "zebra" })).toEqual(["zebra crossing"]);
    // The vector index catches up with the write shortly after it commits.
    const nearest = yield* c.action("nearestNote", { embedding: [1, 0] }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (found) => found === id,
        times: 20,
      }),
    );
    expect(nearest).toBe(id);
  }),
  options,
);

test(
  "a query streams documents and stops after two",
  Effect.gen(function* () {
    const c = yield* convex;
    yield* c.mutation("addNote", { text: "one", embedding: [0, 1] });
    yield* c.mutation("addNote", { text: "two", embedding: [0, 1] });
    yield* c.mutation("addNote", { text: "three", embedding: [0, 1] });
    expect(((yield* c.query("firstTwo")) as Array<string>).length).toBe(2);
  }),
  options,
);

test(
  "a mutation runs a mutation and a query in its own transaction",
  Effect.gen(function* () {
    const c = yield* convex;
    expect(yield* c.mutation("addAndCount", { text: "quokka" })).toBe(1);
  }),
  options,
);

test(
  "a cancelled scheduled function never runs",
  Effect.gen(function* () {
    const c = yield* convex;
    const id = yield* c.mutation("scheduleThenCancel");
    expect(yield* c.query("scheduledState", { id })).toBe("canceled");
  }),
  options,
);

test(
  "a function calls a plain Convex function by reference, and reads its own metadata",
  Effect.gen(function* () {
    const c = yield* convex;
    expect(yield* c.query("callPlain")).toBe("plain");
    expect(yield* c.query("whoRuns")).toBe("extras:whoRuns");
  }),
  options,
);

test(
  "a file uploads, reads back, and deletes",
  Effect.gen(function* () {
    const c = yield* convex;
    const uploadUrl = (yield* c.mutation("uploadUrl")) as string;
    const uploaded = yield* Effect.tryPromise(() =>
      fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      }),
    );
    const { storageId } = (yield* Effect.tryPromise(() => uploaded.json())) as {
      storageId: string;
    };
    const info = (yield* c.query("fileInfo", { id: storageId })) as { url: string; size: number };
    expect(info.size).toBe(5);
    expect(info.url).toContain("http");
    yield* c.mutation("deleteFile", { id: storageId });
    expect(yield* c.query("fileInfo", { id: storageId })).toEqual({ url: null, size: null });
  }),
  options,
);

test(
  "an action stores a file's contents and reads them back",
  Effect.gen(function* () {
    const c = yield* convex;
    const id = yield* c.action("storeText", { text: "from an action" });
    expect(yield* c.action("readText", { id })).toBe("from an action");
  }),
  options,
);

test(
  "a mutation signs a JWT as the deployment",
  Effect.gen(function* () {
    const c = yield* convex;
    const token = (yield* c.mutation("sign")) as string;
    const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ sub: "user-1", aud: "tests" });
  }),
  options,
);

test(
  "an HttpApi in convex/http.ts serves its endpoints and plain routes",
  Effect.gen(function* () {
    const c = yield* convex;
    yield* c.mutation("addNote", { text: "walrus tusk", embedding: [0.5, 0.5] });
    const { siteUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const health = yield* client
      .get(`${siteUrl}/health`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    expect(yield* health.text).toBe("ok");
    const found = yield* client.get(`${siteUrl}/notes?text=walrus`);
    expect(yield* found.json).toEqual(["walrus tusk"]);
  }),
  options,
);

test(
  "a cron runs its declared mutation",
  Effect.gen(function* () {
    const c = yield* convex;
    const ticks = yield* c.query("tickCount").pipe(
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (n) => (n as number) > 0,
        times: 20,
      }),
    );
    expect(ticks as number).toBeGreaterThan(0);
  }),
  options,
);
