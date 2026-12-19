import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as wfp from "@distilled.cloud/cloudflare/workers-for-platforms";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import WfpAccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import WfpAccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for `WriteScripts`: scripts put, read and deleted in a dispatch
 * namespace at runtime, on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:workers-for-platforms", "live"];

/** A dispatch namespace name unique to the stage and the same on every run. */
const namespaceName = (stage: string) =>
  `wfpacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}`;

const Stack = Alchemy.Stack(
  "WfpAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const namespace = yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("AccountNamespace", {
      name: namespaceName(stage),
    });
    const worker = yield* WfpAccountWorker;
    const withToken = yield* WfpAccountTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      namespace: namespace.name,
      stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a
 * `Workers Scripts Write` token kept in the account's Secrets Store, standing
 * in for one made by hand. {@link WfpAccountTokenWorker} finds it with
 * `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "WfpAccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorScriptsWriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Workers Scripts Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorScriptsWriteTokenSecret", {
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
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "WfpAccountBindingsStack", stage };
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
const send = (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.make(method)(url);
    const res = yield* client.execute(
      body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body),
    );
    const text = yield* res.text;
    const parsed = yield* Effect.try(() => JSON.parse(text) as any).pipe(
      Effect.orElseSucceed(() => text),
    );
    return { status: res.status, body: parsed };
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

/** An answer the call didn't expect, unretried. */
class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: unknown }> {
  override get message() {
    return `${this.status} ${JSON.stringify(this.body)?.slice(0, 400)}`;
  }
}

/** The body of a call that answered 200; any other answer fails. */
const ok = (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) =>
  send(method, url, body).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

const source = (answer: string) =>
  `export default { fetch: () => new Response(${JSON.stringify(answer)}) };\n`;

describe.sequential("WorkersForPlatforms account binding", () => {
  test(
    "WriteScripts puts, gets, lists, reads, and tags scripts and secrets",
    Effect.gen(function* () {
      const { url, namespace } = yield* stack;
      const a = `wfpacct-a`;
      const b = `wfpacct-b`;
      const base = `${url}/${namespace}`;
      yield* ok("DELETE", `${base}/${a}`);
      yield* ok("DELETE", `${base}/${b}`);
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const put = yield* ok("POST", `${base}/${a}`, {
            source: source("alpha"),
            tags: ["group-a"],
          });
          expect(put.name).toBe(a);
          expect(put.tags).toEqual(["group-a"]);
          expect(typeof put.etag).toBe("string");
          yield* ok("POST", `${base}/${b}`, { source: source("beta") });

          const got = yield* ok("GET", `${base}/${a}`);
          expect(got.name).toBe(a);
          expect(got.etag).toBe(put.etag);
          expect(got.createdOn).toBe(put.createdOn);
          expect(got.modifiedOn).toBe(put.modifiedOn);
          expect(got.tags).toEqual(["group-a"]);

          const names = (list: { name: string }[]) => list.map((s) => s.name).sort();
          expect(names(yield* ok("GET", base))).toEqual([a, b]);
          expect(names(yield* ok("GET", `${base}?tags=group-a:yes`))).toEqual([a]);
          expect(names(yield* ok("GET", `${base}?tags=group-a:no`))).toEqual([b]);

          const content = yield* ok("GET", `${base}/${a}/content`);
          expect(content.mainModule).toBe("worker.js");
          expect(content.etag).toBe(put.etag);
          expect(content.modules).toEqual([
            { name: "worker.js", type: "application/javascript+module", text: source("alpha") },
          ]);

          const settings = yield* ok("GET", `${base}/${a}/settings`);
          expect(settings.compatibilityDate).toBe("2025-01-01");

          expect(yield* ok("GET", `${base}/${a}/secrets`)).toEqual([]);
          yield* ok("POST", `${base}/${a}/secrets/API_KEY`, { text: "s3cret" });
          expect(yield* ok("GET", `${base}/${a}/secrets`)).toEqual([
            { name: "API_KEY", type: "secret_text" },
          ]);
          yield* ok("DELETE", `${base}/${a}/secrets/API_KEY`);
          expect(yield* ok("GET", `${base}/${a}/secrets`)).toEqual([]);

          expect(yield* ok("GET", `${base}/${a}/tags`)).toEqual(["group-a"]);
          // Putting tags replaces the whole list.
          expect(
            (yield* ok("POST", `${base}/${a}/tags`, { tags: ["tag-x", "tag-y"] })).sort(),
          ).toEqual(["tag-x", "tag-y"]);
          expect((yield* ok("GET", `${base}/${a}/tags`)).sort()).toEqual(["tag-x", "tag-y"]);
          yield* ok("DELETE", `${base}/${a}/tags/tag-x`);
          expect(yield* ok("GET", `${base}/${a}/tags`)).toEqual(["tag-y"]);
          // Deleting a missing tag succeeds.
          yield* ok("DELETE", `${base}/${a}/tags/tag-x`);

          yield* ok("DELETE", `${base}/${a}`);
          expect(yield* ok("GET", `${base}/${a}`)).toBeNull();
        }),
        Effect.all([ok("DELETE", `${base}/${a}`), ok("DELETE", `${base}/${b}`)]).pipe(
          Effect.ignore,
        ),
      );
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteScripts content put again under a second name has an equal etag",
    Effect.gen(function* () {
      const { url, namespace } = yield* stack;
      const a = `wfpacct-src`;
      const b = `wfpacct-second`;
      const base = `${url}/${namespace}`;
      yield* ok("DELETE", `${base}/${a}`);
      yield* ok("DELETE", `${base}/${b}`);
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* ok("POST", `${base}/${a}`, { source: source("same") });
          const putAs = yield* ok("POST", `${base}/${a}/put-as/${b}`);
          expect(putAs.secondEtag).toBe(putAs.etag);
          expect(putAs.second.name).toBe(b);
          expect(putAs.second.etag).toBe(putAs.etag);
        }),
        Effect.all([ok("DELETE", `${base}/${a}`), ok("DELETE", `${base}/${b}`)]).pipe(
          Effect.ignore,
        ),
      );
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteScripts answers undefined for a missing script, and deletes succeed",
    Effect.gen(function* () {
      const { url, namespace } = yield* stack;
      const missing = `wfpacct-missing`;
      const base = `${url}/${namespace}/${missing}`;
      yield* ok("DELETE", base);
      expect(yield* ok("GET", base)).toBeNull();
      expect(yield* ok("GET", `${base}/content`)).toBeNull();
      expect(yield* ok("GET", `${base}/settings`)).toBeNull();
      yield* ok("DELETE", base);
      yield* ok("DELETE", `${base}/secrets/NOPE`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteScripts deleteScriptSecret of a missing secret on a live script succeeds",
    Effect.gen(function* () {
      const { url, namespace } = yield* stack;
      const name = `wfpacct-secret`;
      const base = `${url}/${namespace}/${name}`;
      yield* ok("DELETE", base);
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* ok("POST", base, { source: source("s") });
          yield* ok("DELETE", `${base}/secrets/NOPE`);
        }),
        ok("DELETE", base).pipe(Effect.ignore),
      );
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteScripts with a token from the Secrets Store lists scripts, and creates no token",
    Effect.gen(function* () {
      const { tokenUrl, namespace } = yield* stack;
      const name = `wfpacct-token`;
      const base = `${tokenUrl}/${namespace}`;
      yield* ok("DELETE", `${base}/${name}`);
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* ok("POST", `${base}/${name}`, { source: source("token") });
          const listed: { name: string }[] = yield* ok("GET", base);
          expect(listed.map((s) => s.name)).toContain(name);
        }),
        ok("DELETE", `${base}/${name}`).pipe(Effect.ignore),
      );
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "WriteScripts mints a token with exactly its one permission group, and none with a token",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          WfpAccountWorkerToken: ["Workers Scripts Write"],
        });
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "WriteScripts getScriptContent of a service-worker script fails ScriptContentError",
    () =>
      Effect.gen(function* () {
        const { url, namespace } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const name = `wfpacct-sw`;
        const target = { accountId, dispatchNamespace: namespace, scriptName: name };
        const remove = wfp
          .deleteDispatchNamespaceScript(target)
          .pipe(Effect.catchTag("DispatchNamespaceScriptNotFound", () => Effect.void));
        yield* remove;
        yield* Effect.ensuring(
          Effect.gen(function* () {
            // Service-worker syntax: a body part, not a main module.
            yield* wfp.updateDispatchNamespaceScript({
              ...target,
              metadata: { bodyPart: "worker.js", compatibilityDate: "2025-01-01" },
              files: new File(["addEventListener('fetch', () => {});"], "worker.js", {
                type: "application/javascript",
              }),
            });
            const refused = yield* send("GET", `${url}/${namespace}/${name}/content`);
            expect(refused.status).toBe(500);
            expect(refused.body._tag).toBe("ScriptContentError");
            expect(refused.body.message).toContain("application/javascript");
            expect(refused.body.message).toContain("not multipart/form-data");
          }),
          remove.pipe(Effect.ignore),
        );
      }),
    { tags, timeout: 180_000 },
  );
});
