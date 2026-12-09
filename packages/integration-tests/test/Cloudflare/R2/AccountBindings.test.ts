import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import R2AccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import R2AccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for the account-level R2 bindings, `WriteWorkersR2Storage` and
 * `ReadWorkersR2Storage`: buckets made, read and deleted at runtime, each binding on
 * a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:r2", "live"];

const Stack = Alchemy.Stack(
  "R2AccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* R2AccountWorker;
    const withToken = yield* R2AccountTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a `Workers R2 Storage Write` token
 * kept in the account's Secrets Store, standing in for one made by hand.
 * {@link R2AccountTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "R2AccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorR2WriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Workers R2 Storage Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorR2WriteTokenSecret", {
      store: yield* OperatorStore,
      name: yield* operatorTokenSecretName,
      value: token.value,
    });
    return {};
  }),
);

const stack = beforeAll(deploy(OperatorStack).pipe(Effect.andThen(deploy(Stack))), {
  timeout: 300_000,
});
afterAll.skipIf(!!process.env.NO_DESTROY)(
  destroy(Stack).pipe(Effect.andThen(destroy(OperatorStack))),
  { timeout: 300_000 },
);

/**
 * A bucket name unique to this test case and the stage running it, and the
 * same on every run, within R2's limits (lowercase letters, digits and
 * hyphens, at most 63 characters).
 */
const bucketName = (stage: string, name: string) =>
  Effect.sync(
    () => `r2acct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "R2AccountBindingsStack", stage };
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

// What each wait below retries was measured.
/** Cloudflare's HTML 404 page: a workers.dev URL that doesn't serve yet. */
const isNotServing = (res: { status: number; body: unknown }) =>
  res.status === 404 &&
  typeof res.body === "string" &&
  res.body.trimStart().startsWith("<!DOCTYPE");

/** Cloudflare's 404 page from a workers.dev URL not yet served everywhere. */
class NotServing extends Data.TaggedError("NotServing")<{ url: string }> {}

/**
 * A call's status and body, within 10 s (twice the longest answer measured, so
 * a request that never answers fails). For a while after a deploy any request
 * can meet Cloudflare's 404 page (over 20 s measured on a re-created URL), so
 * that page alone is retried, for up to 90 s, as upstream's
 * test/Cloudflare/Utils/Http.ts allows for it.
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
      isNotServing(res) ? Effect.fail(new NotServing({ url })) : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotServing",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(30)]),
    }),
  );

/** An answer the call didn't expect. Nothing retries it but the waits below, each for what it met. */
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

/**
 * R2 blocks re-creating a bucket name for a minute after its delete
 * (`BucketRecreationBlocked`, measured: "same-name recreation is blocked
 * until" 60 s later). Each case deletes its bucket first, so a create retries
 * that refusal alone, for up to 75 s.
 */
const create = (url: string) =>
  ok("POST", url).pipe(
    Effect.retry({
      while: (e) =>
        e._tag === "Unexpected" &&
        (e.body as { _tag?: string } | null)?._tag === "BucketRecreationBlocked",
      schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(15)]),
    }),
  );

describe.sequential("R2 account binding", () => {
  test(
    "WriteWorkersR2Storage creates, gets, lists and deletes a bucket",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* bucketName(stage, "life");
      yield* ok("DELETE", `${url}/buckets/${name}`);
      const made = yield* create(`${url}/buckets/${name}`);
      expect(made.name).toBe(name);
      expect(made.jurisdiction).toBe("default");
      expect((yield* ok("GET", `${url}/buckets/${name}`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/buckets?nameContains=${name}`)).map(
          (b: { name: string }) => b.name,
        ),
      ).toEqual([name]);
      yield* ok("DELETE", `${url}/buckets/${name}`);
      expect(yield* ok("GET", `${url}/buckets/${name}`)).toBeNull();
      // Deleting a missing bucket succeeds.
      yield* ok("DELETE", `${url}/buckets/${name}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteWorkersR2Storage createBucket of a taken name fails BucketAlreadyExists",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* bucketName(stage, "twice");
      yield* ok("DELETE", `${url}/buckets/${name}`);
      yield* create(`${url}/buckets/${name}`);
      const again = yield* send("POST", `${url}/buckets/${name}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("BucketAlreadyExists");
      yield* ok("DELETE", `${url}/buckets/${name}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteWorkersR2Storage makes, finds and deletes a bucket in the EU jurisdiction",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* bucketName(stage, "eu");
      yield* ok("DELETE", `${url}/buckets/${name}?jurisdiction=eu`);
      const made = yield* create(`${url}/buckets/${name}?jurisdiction=eu`);
      expect(made.jurisdiction).toBe("eu");
      // R2 addresses a bucket by name and jurisdiction.
      expect(yield* ok("GET", `${url}/buckets/${name}`)).toBeNull();
      expect((yield* ok("GET", `${url}/buckets/${name}?jurisdiction=eu`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/buckets?jurisdiction=eu&nameContains=${name}`)).map(
          (b: { name: string }) => b.name,
        ),
      ).toEqual([name]);
      yield* ok("DELETE", `${url}/buckets/${name}?jurisdiction=eu`);
      expect(yield* ok("GET", `${url}/buckets/${name}?jurisdiction=eu`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "WriteWorkersR2Storage deleteBucket of a bucket with objects in it fails BucketNotEmpty",
    () =>
      Effect.gen(function* () {
        const { url, stage } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const name = yield* bucketName(stage, "full");
        yield* r2
          .deleteObject({ accountId, bucketName: name, objectName: "keep.txt" })
          .pipe(Effect.ignore);
        yield* ok("DELETE", `${url}/buckets/${name}`);
        yield* create(`${url}/buckets/${name}`);
        yield* r2.putObject({
          accountId,
          bucketName: name,
          objectName: "keep.txt",
          body: "precious",
        });
        const refused = yield* send("DELETE", `${url}/buckets/${name}`);
        expect(refused.status).toBe(500);
        expect(refused.body._tag).toBe("BucketNotEmpty");
        expect((yield* ok("GET", `${url}/buckets/${name}`)).name).toBe(name);
        yield* r2.deleteObject({ accountId, bucketName: name, objectName: "keep.txt" });
        yield* ok("DELETE", `${url}/buckets/${name}`);
      }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteWorkersR2Storage createBucket with a name Cloudflare refuses fails InvalidBucketName",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // R2 takes lowercase letters, digits and hyphens (measured).
      const refused = yield* send("POST", `${url}/buckets/${"Bad_Name"}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("InvalidBucketName");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteWorkersR2Storage with a token from the Secrets Store creates and deletes a bucket",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* bucketName(stage, "token");
      yield* ok("DELETE", `${tokenUrl}/buckets/${name}`);
      yield* create(`${tokenUrl}/buckets/${name}`);
      expect((yield* ok("GET", `${tokenUrl}/buckets/${name}`)).name).toBe(name);
      yield* ok("DELETE", `${tokenUrl}/buckets/${name}`);
      expect(yield* ok("GET", `${tokenUrl}/buckets/${name}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadWorkersR2Storage lists and reads buckets",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* bucketName(stage, "read");
      yield* ok("DELETE", `${tokenUrl}/buckets/${name}`);
      const made = yield* create(`${tokenUrl}/buckets/${name}`);
      expect(yield* ok("GET", `${tokenUrl}/storage?nameContains=${name}`)).toEqual([made]);
      expect(yield* ok("GET", `${tokenUrl}/storage/${name}`)).toEqual(made);
      yield* ok("DELETE", `${tokenUrl}/buckets/${name}`);
      expect(yield* ok("GET", `${tokenUrl}/storage/${name}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteWorkersR2Storage reads its token from the Secrets
        // Store, so its minted token is for ReadWorkersR2Storage alone.
        expect(yield* mintedTokens(stage)).toEqual({
          R2AccountWorkerToken: ["Workers R2 Storage Write"],
          R2AccountTokenWorkerToken: ["Workers R2 Storage Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
