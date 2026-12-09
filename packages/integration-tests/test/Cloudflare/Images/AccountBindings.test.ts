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
import ImagesReadWorker from "./fixtures/account/read-worker.ts";
import ImagesWriteWorker from "./fixtures/account/write-worker.ts";

/**
 * Live tests for the account-level Images bindings, `WriteImages` and
 * `ReadImagesMetadata`: images made, read and deleted at runtime, each binding
 * on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:images", "live"];

const Stack = Alchemy.Stack(
  "ImagesAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const write = yield* ImagesWriteWorker;
    const read = yield* ImagesReadWorker;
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
    const where = { stack: "ImagesAccountBindingsStack", stage };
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

describe.sequential("Images account bindings", () => {
  test(
    "WriteImages creates a direct upload, reads and deletes its image",
    Effect.gen(function* () {
      const { writeUrl, readUrl } = yield* stack;
      const upload = yield* ok("POST", `${writeUrl}/uploads`);
      yield* Effect.gen(function* () {
        expect(upload.uploadUrl).toMatch(/^https:\/\//);
        expect((yield* ok("GET", `${readUrl}/images/${upload.imageId}`)).id).toBe(upload.imageId);
        // The list holds finished uploads only, not a direct upload's draft.
        expect(Array.isArray(yield* ok("GET", `${readUrl}/images`))).toBe(true);
        // ReadImagesMetadata has no write routes: its token can't change an image.
        expect((yield* send("DELETE", `${readUrl}/images/${upload.imageId}`)).status).toBe(404);
      }).pipe(
        Effect.ensuring(ok("DELETE", `${writeUrl}/images/${upload.imageId}`).pipe(Effect.ignore)),
      );
      expect(yield* ok("GET", `${readUrl}/images/${upload.imageId}`)).toBeNull();
      // Deleting a missing image succeeds.
      yield* ok("DELETE", `${writeUrl}/images/${upload.imageId}`);
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          ImagesWriteWorkerToken: ["Images Write"],
          ImagesReadWorkerToken: ["Images Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
