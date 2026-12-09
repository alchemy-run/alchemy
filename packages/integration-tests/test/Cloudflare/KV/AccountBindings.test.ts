import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as kv from "@distilled.cloud/cloudflare/kv";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import KVAccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import KVAccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for the account-level KV bindings, `WriteStorage` and
 * `ReadStorageMetadata`: namespaces made, read and deleted at runtime, each binding
 * on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:kv", "live"];

const Stack = Alchemy.Stack(
  "KVAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* KVAccountWorker;
    const withToken = yield* KVAccountTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a `Workers KV Storage Write` token
 * kept in the account's Secrets Store, standing in for one made by hand.
 * {@link KVAccountTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "KVAccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorKVWriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Workers KV Storage Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorKVWriteTokenSecret", {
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
 * A namespace title unique to this test case and the stage running it, and
 * the same on every run.
 */
const namespaceTitle = (stage: string, name: string) =>
  Effect.sync(
    () => `kvacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "KVAccountBindingsStack", stage };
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
 * Delete, through the Worker, any namespace left under `title` by an
 * interrupted run, so each case starts from none.
 */
const deleteTitled = (url: string, title: string) =>
  Effect.gen(function* () {
    const all: { id: string; title: string }[] = yield* ok("GET", `${url}/namespaces`);
    for (const ns of all.filter((ns) => ns.title === title)) {
      yield* ok("DELETE", `${url}/namespaces/${ns.id}`);
    }
  });

describe.sequential("KV account bindings", () => {
  test(
    "WriteStorage creates, gets, lists and deletes a namespace",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const title = yield* namespaceTitle(stage, "life");
      yield* deleteTitled(url, title);
      const made = yield* ok("POST", `${url}/namespaces/${title}`);
      expect(made.title).toBe(title);
      expect(made.id).toMatch(/^[0-9a-f]{32}$/);
      expect((yield* ok("GET", `${url}/namespaces/${made.id}`)).title).toBe(title);
      expect((yield* ok("GET", `${url}/namespaces`)).map((ns: { id: string }) => ns.id)).toContain(
        made.id,
      );
      yield* ok("DELETE", `${url}/namespaces/${made.id}`);
      expect(yield* ok("GET", `${url}/namespaces/${made.id}`)).toBeNull();
      // Deleting a missing namespace succeeds.
      yield* ok("DELETE", `${url}/namespaces/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "WriteStorage createNamespace in the us jurisdiction",
    () =>
      Effect.gen(function* () {
        const { url, stage } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const title = yield* namespaceTitle(stage, "us");
        yield* deleteTitled(url, title);
        const made = yield* ok("POST", `${url}/namespaces/${title}?jurisdiction=us`);
        expect(made.title).toBe(title);
        const live = yield* kv.getNamespace({ accountId, namespaceId: made.id });
        expect(live.jurisdiction).toBe("us");
        yield* ok("DELETE", `${url}/namespaces/${made.id}`);
        expect(yield* ok("GET", `${url}/namespaces/${made.id}`)).toBeNull();
      }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteStorage createNamespace of a taken title fails NamespaceTitleAlreadyExists",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const title = yield* namespaceTitle(stage, "twice");
      yield* deleteTitled(url, title);
      const first = yield* ok("POST", `${url}/namespaces/${title}`);
      const again = yield* send("POST", `${url}/namespaces/${title}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("NamespaceTitleAlreadyExists");
      yield* ok("DELETE", `${url}/namespaces/${first.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteStorage createNamespace with a title over KV's limit fails TitleTooLong",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // KV refuses a title over 512 characters (measured).
      const refused = yield* send("POST", `${url}/namespaces/${"t".repeat(513)}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("TitleTooLong");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteStorage with a token from the Secrets Store creates and deletes a namespace",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const title = yield* namespaceTitle(stage, "token");
      yield* deleteTitled(tokenUrl, title);
      const made = yield* ok("POST", `${tokenUrl}/namespaces/${title}`);
      expect((yield* ok("GET", `${tokenUrl}/namespaces/${made.id}`)).title).toBe(title);
      yield* ok("DELETE", `${tokenUrl}/namespaces/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/namespaces/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadStorageMetadata lists and reads namespaces",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const title = yield* namespaceTitle(stage, "meta");
      yield* deleteTitled(tokenUrl, title);
      const made = yield* ok("POST", `${tokenUrl}/namespaces/${title}`);
      expect(
        (yield* ok("GET", `${tokenUrl}/metadata`)).map((ns: { id: string }) => ns.id),
      ).toContain(made.id);
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toEqual(made);
      yield* ok("DELETE", `${tokenUrl}/namespaces/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteStorage reads its token from the Secrets Store,
        // so its minted token is for ReadStorageMetadata alone.
        expect(yield* mintedTokens(stage)).toEqual({
          KVAccountWorkerToken: ["Workers KV Storage Write"],
          KVAccountTokenWorkerToken: ["Workers KV Storage Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
