import * as Cloudflare from "@alchemy.run/cloudflare";
import * as MotherDuck from "@alchemy.run/motherduck";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as SDK from "@distilled.cloud/motherduck";
import {
  check,
  Credentials,
  DEFAULT_API_URL,
  fromApiKey,
} from "@distilled.cloud/motherduck/Credentials";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Retry as MotherDuckRetry } from "@distilled.cloud/motherduck/Retry";
import * as Alchemy from "alchemy";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { BindingDb, bindingUsername } from "./fixtures/resources.ts";
import MotherDuckWorker from "./fixtures/worker.ts";

const options = { providers: Layer.mergeAll(MotherDuck.providers(), Cloudflare.providers()) };
const { test, beforeAll, afterAll, deploy, destroy } = Test.make(options);

const tags = [
  "provider:motherduck",
  "provider:motherduck:query",
  "provider:cloudflare",
  "provider:cloudflare:worker",
  "live",
];

/** Run with the profile's (organization admin) credentials and the stage. */
const asAdmin = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Core.withProviders(effect, options, "MotherDuckBindings");

/**
 * The suite's service account and its read-write token, made by the
 * profile's admin. Alchemy never deletes a service account, so `afterAll`
 * does.
 */
const IdentityStack = Alchemy.Stack(
  "MotherDuckBindingsIdentity",
  { providers: MotherDuck.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const account = yield* MotherDuck.ServiceAccount("Account", {
      username: bindingUsername(yield* Stage),
    });
    const owner = yield* MotherDuck.AccessToken("OwnerToken", {
      serviceAccount: account.username,
    });
    return { username: account.username, token: owner.token };
  }),
);

// An account sees only its own databases, so the Worker's database is
// deployed AS the service account: MotherDuck providers whose credentials
// are the token the identity stack minted. The account also mints the
// Worker's tokens itself.
const owner: { token?: Redacted.Redacted<string> } = {};
const asServiceAccount = Layer.effect(
  MotherDuck.Providers,
  Provider.collection([MotherDuck.AccessToken, MotherDuck.Database]),
).pipe(
  Layer.provide(Layer.mergeAll(MotherDuck.AccessTokenProvider(), MotherDuck.DatabaseProvider())),
  Layer.provideMerge(Layer.succeed(MotherDuckRetry, DeployRetry.policy)),
  Layer.provideMerge(
    Layer.succeed(
      Credentials,
      Effect.suspend(() =>
        owner.token === undefined
          ? Effect.die(new Error("the identity stack has not been deployed"))
          : check({ token: owner.token, apiUrl: DEFAULT_API_URL }).pipe(Effect.orDie),
      ),
    ),
  ),
  Layer.provideMerge(FetchHttpClient.layer),
);

const appProviders = Layer.mergeAll(asServiceAccount, Cloudflare.providers());

const AppStack = Alchemy.Stack(
  "MotherDuckBindingsStack",
  { providers: appProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const db = yield* BindingDb;
    const worker = yield* MotherDuckWorker;
    return { url: worker.url.as<string>(), db: db.name };
  }),
);

/**
 * Delete the suite's own service account, and with it everything it owns.
 * Refuses any username but the one this suite computes from its stage.
 */
const removeAccount = asAdmin(
  Effect.gen(function* () {
    const stage = (yield* Stage).toLowerCase().replace(/[^a-z0-9]/g, "_");
    const username = bindingUsername(yield* Stage);
    if (
      username !== `alchemy_${stage}_binding` ||
      !username.includes(stage) ||
      !username.startsWith("alchemy_")
    ) {
      return yield* Effect.die(
        new Error(`refusing to delete MotherDuck user ${username}: not created by this suite`),
      );
    }
    yield* SDK.deleteUser({ username }).pipe(Effect.catchTag("NotFound", () => Effect.void));
  }),
);

const stack = beforeAll(
  Effect.gen(function* () {
    // An account left by a killed run would fail the deploy as someone else's,
    // and state left with it would hand out its revoked token.
    yield* removeAccount;
    yield* destroy(IdentityStack);
    const identity = yield* deploy(IdentityStack);
    owner.token = identity.token;
    const app = yield* deploy(AppStack);
    // The read binding's read-scaling token reads a replica that trails the
    // database by about a minute; a snapshot publishes the migration now.
    yield* Mcp.queryRw({ sql: `CREATE SNAPSHOT OF "${app.db}"` }).pipe(
      Effect.provide(fromApiKey({ token: identity.token })),
    );
    return { ...app, token: identity.token };
  }),
  { timeout: 120_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    yield* destroy(AppStack);
    yield* destroy(IdentityStack);
  }).pipe(Effect.ensuring(Effect.ignore(removeAccount))),
  { timeout: 120_000 },
);

/** SQL in the suite's database as its owner, out-of-band. */
const asOwner = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { token } = yield* stack;
    return yield* effect.pipe(Effect.provide(fromApiKey({ token })));
  });

/** `get` again until the read replica, a few seconds behind, shows `text`. */
const getUntil = (path: string, text: string) =>
  get(path).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (value) => JSON.stringify(value).includes(text),
      times: 10,
    }),
  );

const get = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    // A fresh workers.dev URL takes a few seconds to serve.
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    return yield* res.json;
  });

describe("Query", () => {
  test(
    "reads rows the migration created, with a read-scaling token",
    Effect.gen(function* () {
      const body = (yield* getUntil("/read", "from-migration")) as {
        rows: Array<{ id: number; body: string }>;
      };
      expect(body.rows).toContainEqual({ id: 1, body: "from-migration" });
    }),
    { tags, timeout: 120_000 },
  );

  test(
    "refuses a write with QueryNotReadOnly",
    Effect.gen(function* () {
      const { db } = yield* stack;
      const body = (yield* get("/read-refuses-write")) as { tag: string };
      expect(body.tag).toBe("QueryNotReadOnly");
      const { rows } = yield* asOwner(
        Mcp.query({ database: db, sql: "select count(*)::integer from notes where id = 99" }),
      );
      expect(rows).toEqual([[0]]);
    }),
    { tags, timeout: 120_000 },
  );

  test(
    "fails SQL DuckDB rejects with QueryFailed",
    Effect.gen(function* () {
      const body = (yield* getUntil("/read-fails", "missing_table")) as {
        tag: string;
        message: string;
      };
      expect(body.tag).toBe("QueryFailed");
      expect(body.message).toContain("missing_table");
    }),
    { tags, timeout: 120_000 },
  );
});

describe("QueryReadWrite", () => {
  test(
    "writes a row and reads it back",
    Effect.gen(function* () {
      const { db } = yield* stack;
      const body = (yield* get("/write?id=7")) as { rows: Array<{ id: number; body: string }> };
      expect(body.rows).toEqual([{ id: 7, body: "from-worker" }]);
      // Out-of-band, as the database's owner.
      const { rows } = yield* asOwner(
        Mcp.query({ database: db, sql: "select body from notes where id = 7" }),
      );
      expect(rows).toEqual([["from-worker"]]);
    }),
    { tags, timeout: 120_000 },
  );
});
