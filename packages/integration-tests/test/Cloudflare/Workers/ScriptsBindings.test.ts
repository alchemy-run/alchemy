import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import ScriptsReadWorker from "./fixtures/scripts/read-worker.ts";
import ScriptsWriteWorker from "./fixtures/scripts/write-worker.ts";

/**
 * Live tests for the account-level Workers Scripts bindings, `WriteScripts`
 * and `ReadScripts`: Workers uploaded, read and deleted at runtime, each
 * binding on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:workers", "live"];

const Stack = Alchemy.Stack(
  "WorkersScriptsBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const write = yield* ScriptsWriteWorker;
    const read = yield* ScriptsReadWorker;
    return {
      writeUrl: write.url.as<string>(),
      readUrl: read.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** A Worker name unique to this test case and the stage running it, and the same on every run. */
const scriptName = (stage: string, name: string) =>
  Effect.sync(
    () => `wsacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

const helloModule = (text: string) =>
  encodeURIComponent(`export default { fetch: () => new Response(${JSON.stringify(text)}) };`);

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "WorkersScriptsBindingsStack", stage };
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
const send = (method: "GET" | "PUT" | "DELETE", url: string) =>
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
const ok = (method: "GET" | "PUT" | "DELETE", url: string) =>
  send(method, url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

describe.sequential("Workers Scripts account bindings", () => {
  test.provider(
    "WriteScripts uploads, reads and deletes a Worker",
    () =>
      Effect.gen(function* () {
        const { writeUrl: url, stage } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const name = yield* scriptName(stage, "life");
        yield* ok("DELETE", `${url}/scripts/${name}`);
        const put = yield* ok("PUT", `${url}/scripts/${name}?module=${helloModule("hello")}`);
        expect(put.name).toBe(name);
        expect(put.compatibilityDate).toBe("2025-01-01");
        // Cloudflare stores the module the binding uploaded.
        const content = yield* workers.getScriptContent({ accountId, scriptName: name });
        expect(content).toBeDefined();
        expect((yield* ok("GET", `${url}/scripts/${name}`)).name).toBe(name);
        expect(
          (yield* ok("GET", `${url}/scripts`)).map((script: { name: string }) => script.name),
        ).toContain(name);
        yield* ok("DELETE", `${url}/scripts/${name}`);
        expect(yield* ok("GET", `${url}/scripts/${name}`)).toBeNull();
        // Deleting a missing Worker succeeds.
        yield* ok("DELETE", `${url}/scripts/${name}`);
      }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteScripts putScript of a Worker that throws at startup fails ScriptStartupError",
    Effect.gen(function* () {
      const { writeUrl: url, stage } = yield* stack;
      const name = yield* scriptName(stage, "boom");
      const refused = yield* send(
        "PUT",
        `${url}/scripts/${name}?module=${encodeURIComponent('throw new Error("boom");')}`,
      );
      expect(refused.status).toBe(500);
      expect(refused.body._tag).toBe("ScriptStartupError");
      expect(yield* ok("GET", `${url}/scripts/${name}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadScripts lists and reads Workers",
    Effect.gen(function* () {
      const { writeUrl, readUrl, stage } = yield* stack;
      const name = yield* scriptName(stage, "read");
      yield* ok("PUT", `${writeUrl}/scripts/${name}?module=${helloModule("read")}`);
      expect(
        (yield* ok("GET", `${readUrl}/scripts`)).map((script: { name: string }) => script.name),
      ).toContain(name);
      expect((yield* ok("GET", `${readUrl}/scripts/${name}`)).name).toBe(name);
      // ReadScripts has no write routes: its token can't change a Worker.
      expect((yield* send("DELETE", `${readUrl}/scripts/${name}`)).status).toBe(404);
      yield* ok("DELETE", `${writeUrl}/scripts/${name}`);
      expect(yield* ok("GET", `${readUrl}/scripts/${name}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          ScriptsWriteWorkerToken: ["Workers Scripts Write"],
          ScriptsReadWorkerToken: ["Workers Scripts Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
