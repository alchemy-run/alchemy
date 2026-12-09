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
import StreamReadWorker from "./fixtures/account/read-worker.ts";
import StreamWriteWorker from "./fixtures/account/write-worker.ts";

/**
 * Live tests for the account-level Stream bindings, `WriteStream` and
 * `ReadStreamMetadata`: videos made, read and deleted at runtime, each binding
 * on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:stream", "live"];

const Stack = Alchemy.Stack(
  "StreamAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const write = yield* StreamWriteWorker;
    const read = yield* StreamReadWorker;
    return {
      writeUrl: write.url.as<string>(),
      readUrl: read.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "StreamAccountBindingsStack", stage };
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

describe.sequential("Stream account bindings", () => {
  test(
    "WriteStream creates a direct upload, reads and deletes its video",
    Effect.gen(function* () {
      const { writeUrl: url } = yield* stack;
      const upload = yield* ok("POST", `${url}/uploads`);
      expect(upload.uploadUrl).toMatch(/^https:\/\//);
      const video = yield* ok("GET", `${url}/videos/${upload.videoId}`);
      expect(video.id).toBe(upload.videoId);
      expect(video.readyToStream).toBe(false);
      expect(video.state).toBe("pendingupload");
      yield* ok("DELETE", `${url}/videos/${upload.videoId}`);
      expect(yield* ok("GET", `${url}/videos/${upload.videoId}`)).toBeNull();
      // Deleting a missing video succeeds.
      yield* ok("DELETE", `${url}/videos/${upload.videoId}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadStreamMetadata lists and reads videos",
    Effect.gen(function* () {
      const { writeUrl, readUrl } = yield* stack;
      const upload = yield* ok("POST", `${writeUrl}/uploads`);
      expect(
        (yield* ok("GET", `${readUrl}/videos`)).map((video: { id: string }) => video.id),
      ).toContain(upload.videoId);
      expect((yield* ok("GET", `${readUrl}/videos/${upload.videoId}`)).id).toBe(upload.videoId);
      // ReadStreamMetadata has no write routes: its token can't change a video.
      expect((yield* send("DELETE", `${readUrl}/videos/${upload.videoId}`)).status).toBe(404);
      yield* ok("DELETE", `${writeUrl}/videos/${upload.videoId}`);
      expect(yield* ok("GET", `${readUrl}/videos/${upload.videoId}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          StreamWriteWorkerToken: ["Stream Write"],
          StreamReadWorkerToken: ["Stream Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
