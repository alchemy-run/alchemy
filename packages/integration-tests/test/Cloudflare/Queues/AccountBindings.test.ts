import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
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
import QueuesAccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import QueuesAccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for the account-level Queues bindings, `WriteQueues` and
 * `ReadQueuesMetadata`: queues made, read and deleted at runtime, each binding
 * on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:queues", "live"];

const Stack = Alchemy.Stack(
  "QueuesAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* QueuesAccountWorker;
    const withToken = yield* QueuesAccountTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a `Queues Write` token
 * kept in the account's Secrets Store, standing in for one made by hand.
 * {@link QueuesAccountTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "QueuesAccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorQueuesWriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Queues Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorQueuesWriteTokenSecret", {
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
 * A queue name unique to this test case and the stage running it, and
 * the same on every run.
 */
const queueName = (stage: string, name: string) =>
  Effect.sync(
    () => `qacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "QueuesAccountBindingsStack", stage };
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
 * Delete, through the Worker, any queue left under `name` by an
 * interrupted run, so each case starts from none.
 */
const deleteNamed = (url: string, name: string) =>
  Effect.gen(function* () {
    const all: { id: string; name: string }[] = yield* ok("GET", `${url}/queues`);
    for (const q of all.filter((q) => q.name === name)) {
      yield* ok("DELETE", `${url}/queues/${q.id}`);
    }
  });

describe.sequential("Queues account bindings", () => {
  test(
    "WriteQueues creates, gets, lists and deletes a queue",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* queueName(stage, "life");
      yield* deleteNamed(url, name);
      const made = yield* ok("POST", `${url}/queues/${name}`);
      expect(made.name).toBe(name);
      expect(made.id).toMatch(/^[0-9a-f]{32}$/);
      expect((yield* ok("GET", `${url}/queues/${made.id}`)).name).toBe(name);
      expect((yield* ok("GET", `${url}/queues`)).map((q: { id: string }) => q.id)).toContain(
        made.id,
      );
      yield* ok("DELETE", `${url}/queues/${made.id}`);
      expect(yield* ok("GET", `${url}/queues/${made.id}`)).toBeNull();
      // Deleting a missing queue succeeds.
      yield* ok("DELETE", `${url}/queues/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteQueues createQueue of a taken name fails QueueAlreadyExists",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* queueName(stage, "twice");
      yield* deleteNamed(url, name);
      const first = yield* ok("POST", `${url}/queues/${name}`);
      const again = yield* send("POST", `${url}/queues/${name}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("QueueAlreadyExists");
      yield* ok("DELETE", `${url}/queues/${first.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteQueues createQueue with a name Queues refuses fails InvalidQueueName",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // Queue names take lowercase letters, digits and hyphens.
      const refused = yield* send("POST", `${url}/queues/${"Bad_Name"}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("InvalidQueueName");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteQueues with a token from the Secrets Store creates and deletes a queue",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* queueName(stage, "token");
      yield* deleteNamed(tokenUrl, name);
      const made = yield* ok("POST", `${tokenUrl}/queues/${name}`);
      expect((yield* ok("GET", `${tokenUrl}/queues/${made.id}`)).name).toBe(name);
      yield* ok("DELETE", `${tokenUrl}/queues/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/queues/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadQueuesMetadata lists and reads queues",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* queueName(stage, "meta");
      yield* deleteNamed(tokenUrl, name);
      const made = yield* ok("POST", `${tokenUrl}/queues/${name}`);
      expect((yield* ok("GET", `${tokenUrl}/metadata`)).map((q: { id: string }) => q.id)).toContain(
        made.id,
      );
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toEqual(made);
      yield* ok("DELETE", `${tokenUrl}/queues/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteQueues reads its token from the Secrets Store,
        // so its minted token is for ReadQueuesMetadata alone.
        expect(yield* mintedTokens(stage)).toEqual({
          QueuesAccountWorkerToken: ["Queues Write"],
          QueuesAccountTokenWorkerToken: ["Queues Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
