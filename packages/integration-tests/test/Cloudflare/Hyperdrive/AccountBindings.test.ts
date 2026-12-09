import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Neon from "@alchemy.run/neon";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import HyperdriveReadWorker from "./fixtures/account/read-worker.ts";
import HyperdriveWriteWorker from "./fixtures/account/write-worker.ts";

/**
 * Live tests for the account-level Hyperdrive bindings, `WriteHyperdrive` and
 * `ReadHyperdrive`: configurations made, read and deleted at runtime against
 * a Neon database, each binding on a token with exactly its one permission
 * group.
 */
const providers = Layer.merge(Cloudflare.providers(), Neon.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:hyperdrive", "provider:neon", "live"];

const Stack = Alchemy.Stack(
  "HyperdriveAccountBindingsStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const project = yield* Neon.Project("HyperdriveAccountOrigin");
    const write = yield* HyperdriveWriteWorker;
    const read = yield* HyperdriveReadWorker;
    return {
      origin: project.origin,
      writeUrl: write.url.as<string>(),
      readUrl: read.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** A configuration name unique to this test case and the stage running it, and the same on every run. */
const configName = (stage: string, name: string) =>
  Effect.sync(
    () => `hdacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "HyperdriveAccountBindingsStack", stage };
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

/** POST a JSON body; the answer's status and body, as {@link send}. */
const post = (url: string, json: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(json)),
    );
    const text = yield* res.text;
    const body = yield* Effect.try(() => JSON.parse(text) as any).pipe(
      Effect.orElseSucceed(() => text),
    );
    return { status: res.status, body };
  }).pipe(
    Effect.timeout("60 seconds"),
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

/** The deployed Neon database as `createConfig`'s JSON origin. */
const originJson = (origin: {
  scheme: string;
  host: string;
  port?: number;
  database: string;
  user: string;
  password: Redacted.Redacted<string>;
}) => ({ ...origin, password: Redacted.value(origin.password) });

/**
 * Create through the Worker. A just-provisioned Neon database is briefly
 * unreachable (`HyperdriveOriginUnavailable`), so that refusal alone is
 * retried.
 */
const create = (url: string, json: unknown) =>
  post(url, json).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
    Effect.retry({
      while: (e) =>
        e._tag === "Unexpected" &&
        (e.body as { _tag?: string } | null)?._tag === "HyperdriveOriginUnavailable",
      schedule: Schedule.spaced("3 seconds"),
      times: 20,
    }),
  );

/** Delete any configuration left under `name` by an interrupted run, so each case starts from none. */
const deleteNamed = (url: string, name: string) =>
  Effect.gen(function* () {
    const all: { id: string; name: string }[] = yield* ok("GET", `${url}/configs`);
    for (const config of all.filter((config) => config.name === name)) {
      yield* ok("DELETE", `${url}/configs/${config.id}`);
    }
  });

describe.sequential("Hyperdrive account bindings", () => {
  test(
    "WriteHyperdrive creates, reads and deletes a configuration",
    Effect.gen(function* () {
      const { writeUrl: url, origin, stage } = yield* stack;
      const name = yield* configName(stage, "life");
      yield* deleteNamed(url, name);
      const made = yield* create(`${url}/configs/${name}`, originJson(origin));
      expect(made.name).toBe(name);
      expect((yield* ok("GET", `${url}/configs/${made.id}`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/configs`)).map((config: { id: string }) => config.id),
      ).toContain(made.id);
      yield* ok("DELETE", `${url}/configs/${made.id}`);
      expect(yield* ok("GET", `${url}/configs/${made.id}`)).toBeNull();
      // Deleting a missing configuration succeeds.
      yield* ok("DELETE", `${url}/configs/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteHyperdrive createConfig of an unreachable origin fails HyperdriveOriginUnavailable",
    Effect.gen(function* () {
      const { writeUrl: url, origin, stage } = yield* stack;
      const name = yield* configName(stage, "unreachable");
      const refused = yield* post(`${url}/configs/${name}`, {
        ...originJson(origin),
        // Nothing answers on this port of the Neon host.
        port: 1,
      });
      expect(refused.status).toBe(500);
      expect(refused.body._tag).toBe("HyperdriveOriginUnavailable");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadHyperdrive lists and reads configurations",
    Effect.gen(function* () {
      const { writeUrl, readUrl, origin, stage } = yield* stack;
      const name = yield* configName(stage, "read");
      yield* deleteNamed(writeUrl, name);
      const made = yield* create(`${writeUrl}/configs/${name}`, originJson(origin));
      expect(
        (yield* ok("GET", `${readUrl}/configs`)).map((config: { id: string }) => config.id),
      ).toContain(made.id);
      expect((yield* ok("GET", `${readUrl}/configs/${made.id}`)).name).toBe(name);
      // ReadHyperdrive has no write routes: its token can't change a configuration.
      expect((yield* send("DELETE", `${readUrl}/configs/${made.id}`)).status).toBe(404);
      yield* ok("DELETE", `${writeUrl}/configs/${made.id}`);
      expect(yield* ok("GET", `${readUrl}/configs/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          HyperdriveWriteWorkerToken: ["Hyperdrive Write"],
          HyperdriveReadWorkerToken: ["Hyperdrive Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
