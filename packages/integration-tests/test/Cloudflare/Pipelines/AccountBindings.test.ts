import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import PipelinesReadWorker from "./fixtures/account/read-worker.ts";
import PipelinesWriteWorker from "./fixtures/account/write-worker.ts";

/**
 * Live tests for the account-level Pipelines bindings, `WritePipelines` and
 * `ReadPipelines`: streams made, read and deleted at runtime, each binding on
 * a token with exactly its permission groups: the Pipelines group and the
 * R2 Storage group the Pipelines API also requires.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:pipelines", "live"];

const Stack = Alchemy.Stack(
  "PipelinesAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const write = yield* PipelinesWriteWorker;
    const read = yield* PipelinesReadWorker;
    return {
      writeUrl: write.url.as<string>(),
      readUrl: read.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** A stream name unique to this test case and the stage running it, and the same on every run. */
const streamName = (stage: string, name: string) =>
  Effect.sync(
    () => `psacct_${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}_${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "PipelinesAccountBindingsStack", stage };
    const state = yield* yield* State;
    const rows = yield* Effect.forEach(yield* state.list(where), (fqn) =>
      state.get({ ...where, fqn }),
    );
    const tokens = rows.filter(
      (row): row is ResourceState =>
        isResourceState(row) && row.resourceType === "Cloudflare.ApiToken.AccountApiToken",
    );
    const minted: Record<string, string[]> = {};
    for (const row of tokens) {
      const { accountId, tokenId } = row.attr as { accountId: string; tokenId: string };
      const live = yield* accounts.getToken({ accountId, tokenId });
      minted[row.logicalId] = (live.policies ?? [])
        .flatMap((policy) => policy.permissionGroups.map((group) => group.name ?? group.id))
        .sort();
    }
    return minted;
  }).pipe(Effect.provide(Cloudflare.state()));

/** Cloudflare's 404 page from a workers.dev URL not yet served everywhere. */
class NotServing extends Data.TaggedError("NotServing")<{ url: string }> {}

/**
 * A call's status and body, within 10 s. For a while after a deploy any
 * request can meet Cloudflare's HTML 404 page, so that page alone is retried,
 * for up to 90 s.
 */
const send = (method: "GET" | "POST" | "DELETE", url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.execute(HttpClientRequest.make(method)(url));
    const text = yield* res.text;
    const body = yield* Effect.try(() => JSON.parse(text) as any).pipe(
      Effect.orElseSucceed(() => text),
    );
    return { status: res.status, body };
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.flatMap((res) =>
      res.status === 404 && typeof res.body === "string" && res.body.trimStart().startsWith("<")
        ? Effect.fail(new NotServing({ url }))
        : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotServing",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(30)]),
    }),
  );

/** An answer the call didn't expect. */
class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: unknown }> {
  override get message() {
    return `${this.status} ${JSON.stringify(this.body)?.slice(0, 400)}`;
  }
}

/** The body of a call that answered 200; any other answer fails, unretried. */
const ok = (method: "GET" | "POST" | "DELETE", url: string) =>
  send(method, url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

/** Delete any stream left under `name` by an interrupted run, so each case starts from none. */
const deleteNamed = (url: string, name: string) =>
  Effect.gen(function* () {
    const found: { id: string; name: string }[] = yield* ok("GET", `${url}/streams?name=${name}`);
    for (const stream of found.filter((stream) => stream.name === name)) {
      yield* ok("DELETE", `${url}/streams/${stream.id}`);
    }
  });

describe.sequential("Pipelines account bindings", () => {
  test(
    "WritePipelines creates, reads and deletes a stream",
    Effect.gen(function* () {
      const { writeUrl: url, stage } = yield* stack;
      const name = yield* streamName(stage, "life");
      yield* deleteNamed(url, name);
      const made = yield* ok("POST", `${url}/streams/${name}`);
      expect(made.name).toBe(name);
      expect((yield* ok("GET", `${url}/streams/${made.id}`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/streams?name=${name}`)).map(
          (stream: { id: string }) => stream.id,
        ),
      ).toEqual([made.id]);
      yield* ok("DELETE", `${url}/streams/${made.id}`);
      expect(yield* ok("GET", `${url}/streams/${made.id}`)).toBeNull();
      // Deleting a missing stream succeeds.
      yield* ok("DELETE", `${url}/streams/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WritePipelines createStream of a taken name fails StreamAlreadyExists",
    Effect.gen(function* () {
      const { writeUrl: url, stage } = yield* stack;
      const name = yield* streamName(stage, "twice");
      yield* deleteNamed(url, name);
      const first = yield* ok("POST", `${url}/streams/${name}`);
      const again = yield* send("POST", `${url}/streams/${name}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("StreamAlreadyExists");
      yield* ok("DELETE", `${url}/streams/${first.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WritePipelines createStream with a name Pipelines refuses fails InvalidStreamName",
    Effect.gen(function* () {
      const { writeUrl: url } = yield* stack;
      // Stream names take letters, digits and underscores.
      const refused = yield* send("POST", `${url}/streams/${"bad-name"}`);
      expect(refused.status).toBe(500);
      expect(refused.body._tag).toBe("InvalidStreamName");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadPipelines lists and reads streams",
    Effect.gen(function* () {
      const { writeUrl, readUrl, stage } = yield* stack;
      const name = yield* streamName(stage, "read");
      yield* deleteNamed(writeUrl, name);
      const made = yield* ok("POST", `${writeUrl}/streams/${name}`);
      expect(
        (yield* ok("GET", `${readUrl}/streams?name=${name}`)).map(
          (stream: { id: string }) => stream.id,
        ),
      ).toEqual([made.id]);
      expect((yield* ok("GET", `${readUrl}/streams/${made.id}`)).name).toBe(name);
      // ReadPipelines has no write routes: its token can't change a stream.
      expect((yield* send("DELETE", `${readUrl}/streams/${made.id}`)).status).toBe(404);
      yield* ok("DELETE", `${writeUrl}/streams/${made.id}`);
      expect(yield* ok("GET", `${readUrl}/streams/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its permission groups",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          PipelinesWriteWorkerToken: ["Pipelines Write", "Workers R2 Storage Write"],
          PipelinesReadWorkerToken: ["Pipelines Read", "Workers R2 Storage Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
