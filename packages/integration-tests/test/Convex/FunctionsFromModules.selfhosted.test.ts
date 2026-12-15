// Deploy served functions, routes, schedules and components to a local Convex backend.
import { createSign, generateKeyPairSync } from "node:crypto";
import { pathToFileURL } from "node:url";
import * as Convex from "@alchemy.run/convex";
import { mintAdminKey } from "@alchemy.run/convex/internal/adminKey";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";
import { Audit, AuditWithJob } from "./fixtures/effect-modules/src/audit/component.ts";
import { auditFunctions } from "./fixtures/effect-modules/src/audited.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { digest } from "./fixtures/effect-modules/src/digest.ts";
import { Counter, hitFunctions } from "./fixtures/effect-modules/src/hits.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { whoami as identityQuery } from "./fixtures/effect-modules/src/identity.ts";
import { UnknownFunction } from "./fixtures/effect-modules/src/invalid-crons.ts";
import { missing, anotherList, selected } from "./fixtures/effect-modules/src/invalid.ts";
import { countMarks } from "./fixtures/effect-modules/src/marks.ts";
import { messageFunctions } from "./fixtures/effect-modules/src/messages.live.ts";
import { Messages } from "./fixtures/effect-modules/src/messages.ts";
import { camelCase as camelCaseAction } from "./fixtures/effect-modules/src/names.ts";
import { insertRaw as rawMutation } from "./fixtures/effect-modules/src/raw.ts";
import { countMessages } from "./fixtures/effect-modules/src/stats.ts";
import {
  DeclaredMessages,
  declaredFunctions,
} from "./fixtures/effect-modules/src/variants/declared.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

const options = {
  tags: ["local", "provider:convex", "provider:convex:functions"],
  timeout: 120_000,
};

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

const INSTANCE_NAME = "alchemy-push-test";
/** A fixed test secret: 32 bytes, hex. */
const INSTANCE_SECRET = Redacted.make(
  "4361726c4d6172784361726c4d6172784361726c4d6172784361726c4d617278",
);

type WithoutTarget<T> = T extends unknown ? Omit<T, "backend" | "deployment"> : never;
type Push = WithoutTarget<Convex.FunctionsDeclaration>;

/** A default-runtime module, a Node.js module, a module in a folder, and the table. */
const APP = {
  functions: [...messageFunctions, digest, countMessages],
  schema: [Messages],
} satisfies Push;

const REVISIONS = ["first", "second"] as const;

interface Backend {
  readonly url: string;
  /** Where the backend serves HTTP actions. */
  readonly siteUrl: string;
  readonly adminKey: Redacted.Redacted<string>;
  readonly port: number;
  readonly sitePort: number;
}

const makeBackend = Effect.gen(function* () {
  const port = yield* findAvailablePort();
  const sitePort = yield* findAvailablePort();
  const adminKey = yield* mintAdminKey({
    instanceName: INSTANCE_NAME,
    instanceSecret: INSTANCE_SECRET,
  });
  return {
    url: `http://127.0.0.1:${port}`,
    siteUrl: `http://127.0.0.1:${sitePort}`,
    adminKey,
    port,
    sitePort,
  } satisfies Backend;
});

/** `push` can be made from the id of the container, an output that is known only at deploy. */
const app = (
  suffix: string,
  backend: Backend,
  push?: Push | ((containerId: Output.Output<string>) => Push),
  strategy?: Convex.PushStrategy,
) =>
  Effect.gen(function* () {
    const container = yield* Docker.Container(`Backend-${suffix}`, {
      image: BACKEND_IMAGE,
      environment: {
        INSTANCE_NAME,
        INSTANCE_SECRET,
        // A Node.js action calls the backend at this address, from inside the container.
        CONVEX_CLOUD_ORIGIN: "http://127.0.0.1:3210",
        CONVEX_SITE_ORIGIN: "http://127.0.0.1:3211",
      },
      ports: [
        { external: backend.port, internal: 3210 },
        { external: backend.sitePort, internal: 3211 },
      ],
      start: true,
    });
    if (push !== undefined) {
      const resource = Convex.Functions(`Functions-${suffix}`, {
        backend: { url: Output.map(container.id, () => backend.url), adminKey: backend.adminKey },
        ...(typeof push === "function" ? push(container.id) : push),
      });
      yield* strategy ? resource.pipe(Convex.withPushStrategy(strategy)) : resource;
    }
  });

const ready = (backend: Backend) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(`${backend.url}/version`)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
  });

/** The answer of a query of the dashboard, which only the admin key may call. */
const adminQuery = (backend: Backend, path: string) =>
  Effect.tryPromise(async (): Promise<unknown> => {
    const response = await fetch(`${backend.url}/api/query`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Convex ${Redacted.value(backend.adminKey)}`,
      },
      body: JSON.stringify({ path, args: {}, format: "json" }),
    });
    return await response.json();
  });

/**
 * The mutation and the query of the default runtime, the Node.js action that
 * calls the query, and the query of the module in a folder. Each way writes
 * to its own channel, so the answers of two ways can be compared.
 */
const exercise = (backend: Backend, channel: string) =>
  Effect.gen(function* () {
    const client = new ConvexHttpClient(backend.url);
    const id: string = yield* Effect.tryPromise(() =>
      client.mutation(anyApi.messages!.add!, { channel, body: "hello" }),
    );
    expect(typeof id).toBe("string");
    const rows: ReadonlyArray<{ readonly body: string }> = yield* Effect.tryPromise(() =>
      client.query(anyApi.messages!.list!, { channel }),
    );
    const sha256: string = yield* Effect.tryPromise(() =>
      client.action(anyApi.digest!.sha256!, { channel }),
    );
    const count: number = yield* Effect.tryPromise(() =>
      client.query(anyApi.stats!.channels!.count!, { channel }),
    );
    return { bodies: rows.map((row) => row.body), sha256, count };
  });

test.provider(
  "a default-runtime module and a Node.js module are pushed together from memory",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("both", backend));
      yield* ready(backend);

      yield* stack.deploy(app("both", backend, APP));
      const messages = yield* exercise(backend, "messages");
      expect(messages).toEqual({
        bodies: ["hello"],
        // SHA-256 of "hello", made by `node:crypto` in the Node.js runtime.
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        count: 1,
      });

      // The second implementation's Layer also provides the mutation. Deploy only
      // its query from a different source file and keep the same public path.
      yield* stack.deploy(app("both", backend, { functions: [anotherList], schema: [Messages] }));
      expect((yield* listed(backend, "messages")).map((row) => row.body)).toEqual(["hello"]);
      const removed = yield* Effect.tryPromise(() =>
        new ConvexHttpClient(backend.url).mutation(anyApi.messages!.add!, {
          channel: "messages",
          body: "gone",
        }),
      ).pipe(Effect.exit);
      expect(Exit.isFailure(removed) ? Cause.pretty(removed.cause) : "").toContain(
        "Could not find public function for 'messages:add'",
      );
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "planning follows imported code and a strategy pushes each revision of it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const fs = yield* FileSystem.FileSystem;
      const directory = MODULES_DIR + "/.alchemy";
      yield* fs.makeDirectory(directory, { recursive: true });
      const dir = yield* fs.makeTempDirectoryScoped({ directory, prefix: "imports-" });
      const write = (value: string) =>
        fs.writeFileString(dir + "/helper.ts", "export const answer = " + JSON.stringify(value));
      yield* write("one");
      yield* fs.makeDirectory(dir + "/app");
      yield* fs.writeFileString(dir + "/app/package.json", "{}");
      yield* fs.writeFileString(dir + "/app/convex.json", "unrelated");
      const file = dir + "/app/query.ts";
      yield* fs.writeFileString(
        file,
        `
        import * as Convex from "@alchemy.run/convex/Server";
        import * as Effect from "effect/Effect";
        import * as Layer from "effect/Layer";
        import * as Schema from "effect/Schema";
        import { answer } from "../helper.ts";
        class Read extends Convex.Query<Read>()("info:read", { args: Schema.Struct({}), returns: Schema.String }) {}
        export const read = Convex.serve(Read, Layer.succeed(Read, () => Effect.succeed(answer)), { main: import.meta.url });
      `,
      );
      const { read } = yield* Effect.promise(
        (): Promise<{ read: Convex.ServedFunction }> => import(pathToFileURL(file).href),
      );
      const query = () =>
        Effect.tryPromise(() => new ConvexHttpClient(backend.url).query(anyApi.info!.read!));
      yield* stack.deploy(app("imports", backend));
      yield* ready(backend);
      const program = (strategy?: Convex.PushStrategy) =>
        app("imports", backend, { functions: [read] }, strategy);
      const action = (strategy?: Convex.PushStrategy) =>
        stack
          .plan(program(strategy))
          .pipe(
            Effect.map(
              (plan) =>
                Object.values(plan.resources).find(
                  (entry) => entry.resource.Type === "Convex.Functions",
                )?.action,
            ),
          );
      yield* stack.deploy(program());
      expect(yield* query()).toBe("one");
      yield* fs.writeFileString(dir + "/app/README.md", "unrelated");
      expect(yield* action()).toBe("noop");
      yield* write("two");
      expect(yield* action()).toBe("update");
      yield* stack.deploy(program());
      expect(yield* query()).toBe("two");
      const strategy: Convex.PushStrategy = {
        inputKey: () => Effect.succeed("install"),
        run: Effect.fn(function* (push) {
          yield* push;
          yield* write("three");
          yield* push;
        }),
      };
      yield* stack.deploy(program(strategy));
      expect(yield* query()).toBe("three");
      expect(yield* action(strategy)).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

interface DeclaredRow {
  readonly _id: string;
  readonly body: string;
  readonly delivered?: boolean;
}

test.provider(
  "a module whose Layer reads Config in a constructor, schedules an internal mutation, runs functions from an action and fails with a typed error answers",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("declared", backend));
      yield* ready(backend);
      const client = new ConvexHttpClient(backend.url);
      const list = (channel: string) =>
        Effect.tryPromise((): Promise<ReadonlyArray<DeclaredRow>> =>
          client.query(anyApi.messages!.list!, { channel }),
        );

      for (const revision of REVISIONS) {
        // Each revision has its own prefix and channel, so the second push must replace the first.
        const prefix = `${revision}> `;
        yield* stack.deploy(
          app("declared", backend, {
            functions: declaredFunctions,
            schema: [DeclaredMessages],
            env:
              revision === "first"
                ? Output.literal({ MESSAGE_PREFIX: prefix })
                : Effect.succeed({ MESSAGE_PREFIX: prefix }),
          }),
        );
        const id: string = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.messages!.add!, { channel: revision, body: "hello" }),
        );
        // The constructor read MESSAGE_PREFIX from the deployment's variables.
        expect(yield* list(revision)).toMatchObject([
          { _id: id, channel: revision, body: `${prefix}hello` },
        ]);
        // `add` scheduled the internal `markDelivered`, which runs after the insert commits.
        const delivered = yield* list(revision).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (rows) => rows[0]?.delivered === true,
            times: 40,
          }),
        );
        expect(delivered[0]?.delivered).toBe(true);
        // The action runs the query and the mutation.
        const count: number = yield* Effect.tryPromise(() =>
          client.action(anyApi.messages!.summarize!, { channel: revision }),
        );
        expect(count).toBe(1);
        expect((yield* list(revision)).map((row) => row.body)).toContain(`${prefix}1 messages`);
        // A typed failure reaches the caller as a ConvexError with the encoded value.
        const failure = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.messages!.add!, { channel: "", body: "x" }),
        ).pipe(Effect.flip);
        expect(String(failure.cause)).toContain("EmptyChannel");
      }
      expect(yield* fs.exists(`${MODULES_DIR}/.alchemy/convex/Functions-declared/app/convex`)).toBe(
        false,
      );
      yield* stack.destroy();
    }),
  options,
);

/** The schema that the backend holds as the active one, in its own JSON text. */
const Schemas = Schema.Struct({
  value: Schema.Struct({ active: Schema.optional(Schema.String) }),
});

const activeSchema = (backend: Backend) =>
  adminQuery(backend, "_system/frontend/getSchemas").pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schemas)),
    Effect.map(({ value }): unknown =>
      value.active === undefined ? null : JSON.parse(value.active),
    ),
  );

/** A document for `messages` whose `channel` is a number. The table wants a string. */
const insertRaw = (backend: Backend) =>
  Effect.tryPromise({
    try: (): Promise<null> =>
      new ConvexHttpClient(backend.url).mutation(anyApi.raw!.insert!, { channel: 1 }),
    catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
  });

/**
 * A hand-written app whose `convex/schema.ts` imports the same table, which
 * Convex's bundler bundles with the code of the app. The test writes it
 * below the fixture, so its imports resolve as the ones of the fixture.
 */
const handWrittenSchema = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const rootDir = `${MODULES_DIR}/.alchemy/hand-written-schema`;
  yield* fs.remove(rootDir, { recursive: true, force: true });
  yield* fs.makeDirectory(`${rootDir}/convex`, { recursive: true });
  yield* fs.copyFile(`${MODULES_DIR}/package.json`, `${rootDir}/package.json`);
  yield* fs.writeFileString(
    `${rootDir}/convex/schema.ts`,
    [
      `import * as Convex from "@alchemy.run/convex/Server";`,
      `import { Messages } from "../../../src/messages.ts";`,
      ``,
      `export default Convex.schema(Messages);`,
      ``,
    ].join("\n"),
  );
  // Git ignores the folder, so no file of it is watched.
  return { rootDir, memo: false } satisfies Push;
});

test.provider(
  "the schema written from data has the index, is enforced, and is for the backend the same as the schema bundled from code",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("schema", backend));
      yield* ready(backend);
      expect(yield* activeSchema(backend)).toBe(null);

      const withRaw = { ...APP, functions: [...APP.functions, rawMutation] };
      yield* stack.deploy(app("schema", backend, withRaw));
      // The query of `messages:list` reads by the index `by_channel`.
      expect((yield* exercise(backend, "schema-modules")).bodies).toEqual(["hello"]);
      // The backend refuses a document that the schema does not allow.
      const refused = yield* insertRaw(backend).pipe(Effect.flip);
      expect(refused).toContain("does not match the schema");
      expect(refused).toContain("channel");
      const fromModules = yield* activeSchema(backend);

      // The same table as a schema module that is bundled from code.
      const folder = app("schema", backend, yield* handWrittenSchema);
      const plan = yield* stack.plan(folder);
      const change = Object.values(plan.resources).find(
        (entry) => entry.resource.Type === "Convex.Functions",
      );
      expect(change?.action === "update" ? change.deletes : []).toContainEqual({
        name: "previous function set (switching between folder and declarations)",
        type: "Convex.Functions",
      });
      yield* stack.deploy(folder);
      const fromCode = yield* activeSchema(backend);
      expect(fromCode).not.toBe(null);
      expect(fromModules).toEqual(fromCode);

      // Without a schema the same write passes. Then the schema comes back,
      // and the backend refuses the push for the document that is there.
      yield* stack.deploy(app("schema", backend, { functions: [rawMutation] }));
      expect(yield* activeSchema(backend)).toBe(null);
      expect(yield* insertRaw(backend)).toBe(null);
      const exit = yield* stack.deploy(app("schema", backend, withRaw)).pipe(Effect.exit);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      expect(message).toContain("SchemaValidationFailed");
      yield* stack.destroy();
    }),
  options,
);

const listed = (backend: Backend, channel: string) =>
  Effect.tryPromise((): Promise<ReadonlyArray<{ readonly body: string }>> =>
    new ConvexHttpClient(backend.url).query(anyApi.messages!.list!, { channel }),
  );

/** What the dashboard's list of cron jobs says about a job, as far as the test reads it. */
const CronJobs = Schema.Struct({
  value: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      // The next time, in nanoseconds, as a decimal number in a string.
      nextRun: Schema.Struct({ nextTs: Schema.String }),
    }),
  ),
});

test.provider(
  `a cron job runs a mutation, and HTTP routes read and write through functions`,
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("special", backend));
      yield* ready(backend);
      yield* stack.deploy(app("special", backend, { ...APP, crons: AppCrons, http: AppHttp }));

      // The job `tick` adds a message to the channel `cron` each second.
      const ticks = yield* listed(backend, "cron").pipe(
        Effect.repeat({
          until: (rows) => rows.length >= 2,
          schedule: Schedule.spaced("1 second"),
          times: 10,
        }),
      );
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      expect(ticks.every((row) => row.body === "tick")).toBe(true);
      // The job `weekly` has not run. The backend read `0 9 * * MON` as
      // Monday at 09:00 UTC: the dashboard's query gives the next time.
      expect(yield* listed(backend, "weekly")).toEqual([]);
      const answer = yield* adminQuery(backend, "_system/frontend/listCronJobs");
      const { value: jobs } = yield* Schema.decodeUnknownEffect(CronJobs)(answer);
      expect(jobs.map((job) => job.name).toSorted()).toEqual(["tick", "weekly"]);
      const next = jobs.find((job) => job.name === "weekly")?.nextRun.nextTs ?? "0";
      const monday = new Date(Number(BigInt(next) / 1_000_000n));
      expect([monday.getUTCDay(), monday.getUTCHours(), monday.getUTCMinutes()]).toEqual([1, 9, 0]);

      // Plain HTTP against the address where the backend serves HTTP actions.
      const call = (path: string, init?: RequestInit) =>
        Effect.tryPromise(async () => {
          const response = await fetch(`${backend.siteUrl}${path}`, init);
          return { status: response.status, body: await response.text() };
        });
      const posted = yield* call("/channels/web/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "from http" }),
      });
      expect(posted.status).toBe(201);
      expect(typeof JSON.parse(posted.body).id).toBe("string");
      const got = yield* call("/channels/web/messages");
      expect(got).toEqual({ status: 200, body: JSON.stringify(["from http"]) });
      // The mutation behind the route wrote what the query of the app reads.
      expect((yield* listed(backend, "web")).map((row) => row.body)).toEqual(["from http"]);
      expect((yield* call("/no-such-route")).status).toBe(404);
      yield* stack.destroy();
    }),
  options,
);

const NOWHERE = { url: "http://127.0.0.1:9", adminKey: Redacted.make("not-a-key") };

test.provider(
  "a cron job for a function that no module serves stops the deploy and names the job and the function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Written next to `functions` it is a type error. So the props reach the
      // resource by a type that does not know the modules.
      const push: Push = { ...APP, crons: UnknownFunction };
      const exit = yield* stack
        .deploy(Convex.Functions("Functions-invalid-cron", { backend: NOWHERE, ...push }))
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      expect(message).toContain("InvalidConvexProject");
      expect(message).toContain(
        'The cron job "haunt" runs "ghost:run", which is missing from `functions`.',
      );
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "an Effect supplying the props cannot bypass function selection and push the folder",
  (stack) =>
    Effect.gen(function* () {
      const mixed = Effect.succeed({
        backend: NOWHERE,
        rootDir: MODULES_DIR,
        functions: messageFunctions,
      });
      // @ts-expect-error check runtime behaviour for untyped callers too
      const refused = yield* stack.plan(Convex.Functions("Mixed", mixed)).pipe(Effect.exit);
      expect(Exit.isFailure(refused) ? Cause.pretty(refused.cause) : "").toContain(
        "Choose a project folder or explicit declarations",
      );
      const props = Effect.succeed({ backend: NOWHERE, functions: selected });
      const exit = yield* stack.plan(Convex.Functions("Backend", props)).pipe(Effect.exit);
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
        'must export the selected function "messages:list"',
      );
    }),
  options,
);

test.provider(
  "a missing implementation or HTTP router in the function list fails before a push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const exit = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: NOWHERE,
            functions: [missing],
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
        'The Layer for "messages:add" does not implement that function.',
      );
      const routes = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: NOWHERE,
            // @ts-expect-error HTTP routes are separate from queries, mutations and actions
            functions: [AppHttp],
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(routes) ? Cause.pretty(routes.cause) : "").toContain(
        "Each entry in `functions` must be an export of Convex.serve",
      );
      yield* stack.destroy();
    }),
  options,
);

/**
 * A key pair of the test: the public key as a JWKS in a `data:` URI, which
 * Convex takes in place of an address, and a signer of tokens.
 */
const makeKeys = (kid: string) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwks = {
    keys: [{ ...publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid }],
  };
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    jwks: `data:text/plain;charset=utf-8;base64,${Buffer.from(JSON.stringify(jwks)).toString("base64")}`,
    token: (claims: { readonly iss: string; readonly sub: string; readonly aud: string }) => {
      const seconds = Math.floor(Date.now() / 1000);
      const head = `${part({ alg: "RS256", typ: "JWT", kid })}.${part({ ...claims, iat: seconds, exp: seconds + 600 })}`;
      const signature = createSign("RSA-SHA256").update(head).sign(privateKey);
      return `${head}.${signature.toString("base64url")}`;
    },
  };
};

/** What `identity:whoami` answers for `token`, or the text of the backend's refusal. */
const whoami = (backend: Backend, token?: string) =>
  Effect.tryPromise({
    try: (): Promise<{ readonly subject: string; readonly issuer: string } | null> => {
      const client = new ConvexHttpClient(backend.url);
      if (token !== undefined) client.setAuth(token);
      return client.query(anyApi.identity!.whoami!, {});
    },
    catch: (cause) => `refused: ${cause instanceof Error ? cause.message : String(cause)}`,
  }).pipe(Effect.match({ onFailure: (refused) => refused, onSuccess: (identity) => identity }));

const AUDIENCE = "alchemy-test";

test.provider(
  "named props: a token of the custom JWT provider in `auth` gives the identity, and no token, another issuer or another key gives none",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("auth", backend));
      yield* ready(backend);
      const keys = makeKeys("test-key");
      const stranger = makeKeys("test-key");
      const push =
        (issuer: string) =>
        (containerId: Output.Output<string>): Push => ({
          functions: [identityQuery],
          auth: {
            providers: [
              {
                type: "customJwt",
                // A value that is known only at deploy, as the output of another resource.
                issuer: Output.map(containerId, () => issuer),
                jwks: keys.jwks,
                algorithm: "RS256",
                applicationID: AUDIENCE,
              },
            ],
          },
        });

      // Each way gets an issuer of its own, so the second push must replace the first config.
      for (const revision of REVISIONS) {
        const issuer = `https://${revision}.tokens.example.com`;
        yield* stack.deploy(app("auth", backend, push(issuer)));
        const answers = {
          noToken: yield* whoami(backend),
          signed: yield* whoami(backend, keys.token({ iss: issuer, sub: "user-1", aud: AUDIENCE })),
          otherIssuer: yield* whoami(
            backend,
            keys.token({ iss: "https://elsewhere.example.com", sub: "user-1", aud: AUDIENCE }),
          ),
          otherKey: yield* whoami(
            backend,
            stranger.token({ iss: issuer, sub: "user-1", aud: AUDIENCE }),
          ),
          otherAudience: yield* whoami(
            backend,
            keys.token({ iss: issuer, sub: "user-1", aud: "another-app" }),
          ),
        };
        expect(answers.noToken).toBe(null);
        expect(answers.signed).toEqual({ subject: "user-1", issuer });
        // The backend does not run the query without an identity: it refuses the call.
        expect(answers.otherIssuer).toContain("NoAuthProvider");
        expect(answers.otherIssuer).toContain(`CustomJWT(issuer=${issuer}, app_id=${AUDIENCE})`);
        expect(answers.otherAudience).toContain("NoAuthProvider");
        expect(answers.otherKey).toContain("InvalidAuthHeader");
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "named props: a package in `node.externalPackages` stays out of the bundle, and the backend installs it for a Node.js action",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("external", backend));
      yield* ready(backend);
      const camelCase = Effect.tryPromise((): Promise<string> =>
        new ConvexHttpClient(backend.url).action(anyApi.names!.camelCase!, {
          text: "external packages-work",
        }),
      );

      yield* stack.deploy(
        app("external", backend, {
          functions: [camelCaseAction],
          node: { externalPackages: ["camelcase"] },
        }),
      );
      expect(yield* camelCase).toBe("externalPackagesWork");

      yield* stack.deploy(app("external", backend, { functions: [camelCaseAction] }));
      expect(yield* camelCase).toBe("externalPackagesWork");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "named props: a component from npm is mounted by `components`, and a mutation of the app calls its functions",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("components", backend));
      yield* ready(backend);

      yield* stack.deploy(
        app("components", backend, {
          functions: hitFunctions,
          components: [Counter],
        }),
      );
      const client = new ConvexHttpClient(backend.url);
      const hit = (name: string) =>
        Effect.tryPromise({
          try: (): Promise<number> => client.mutation(anyApi.hits!.hit!, { name }),
          catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
        });
      const count = (name: string) =>
        Effect.tryPromise((): Promise<number> => client.query(anyApi.hits!.count!, { name }));

      // The component keeps the count in tables of its own.
      expect(yield* count("home")).toBe(0);
      expect(yield* hit("home")).toBe(1);
      expect(yield* hit("home")).toBe(2);
      expect(yield* hit("about")).toBe(1);
      expect(yield* count("home")).toBe(2);
      // What the backend says it has mounted.
      const mounted = yield* adminQuery(backend, "_system/frontend/components:list");
      expect(JSON.stringify(mounted)).toContain("shardedCounter");

      // A push without the component passes: no module says which components
      // it calls. The function then fails when it is called.
      yield* stack.deploy(app("components", backend, { functions: hitFunctions }));
      const unmounted = yield* hit("home").pipe(Effect.flip);
      expect(unmounted).toContain("shardedCounter");
      yield* stack.destroy();
    }),
  options,
);

interface AuditEntry {
  readonly action: string;
  readonly detail: string;
  readonly at: number;
}

/** The functions of the fixture's module `audited`, which call the component `audit`. */
const audited = (backend: Backend, client = new ConvexHttpClient(backend.url)) => ({
  record: (action: string, detail: string) =>
    Effect.tryPromise({
      try: (): Promise<null> => client.mutation(anyApi.audited!.record!, { action, detail }),
      catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
    }),
  recent: Effect.tryPromise((): Promise<ReadonlyArray<AuditEntry>> =>
    client.query(anyApi.audited!.recent!, { limit: 100 }),
  ),
  direct: Effect.tryPromise((): Promise<number> => client.query(anyApi.audited!.direct!, {})),
  variables: (name: string) =>
    Effect.tryPromise((): Promise<{ app: string | null; component: string | null }> =>
      client.query(anyApi.audited!.variables!, { name }),
    ),
  caller: Effect.tryPromise((): Promise<string | null> =>
    client.query(anyApi.audited!.caller!, {}),
  ),
  fromAction: (detail: string) =>
    Effect.tryPromise((): Promise<number> =>
      client.action(anyApi.audited!.fromAction!, { detail }),
    ),
});

test.provider(
  "a component that the app defines has its own table, and the app writes and reads it only through the declared functions of the component",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("local-component", backend));
      yield* ready(backend);
      const calls = audited(backend);
      const keys = makeKeys("test-key");
      const issuer = "https://tokens.example.com";
      const token = keys.token({ iss: issuer, sub: "user-1", aud: AUDIENCE });
      const signedIn = new ConvexHttpClient(backend.url);
      signedIn.setAuth(token);

      for (const [index, revision] of REVISIONS.entries()) {
        yield* stack.deploy(
          app("local-component", backend, {
            functions: [...auditFunctions, identityQuery],
            components: [Audit],
            auth: {
              providers: [
                {
                  type: "customJwt",
                  issuer,
                  jwks: keys.jwks,
                  algorithm: "RS256",
                  applicationID: AUDIENCE,
                },
              ],
            },
            env: { AUDIT_PROBE: revision },
          }),
        );
        // A mutation of the app appends through the component, in its own transaction.
        expect(yield* calls.record(revision, "hello")).toBeNull();
        const entries = yield* calls.recent;
        // The second push kept what the first one wrote: the component keeps its identity across revisions.
        expect(entries.map((entry) => entry.action).toSorted()).toEqual(
          REVISIONS.slice(0, index + 1)
            // Each earlier revision also wrote one entry from its action, below.
            .flatMap((way) => (way === revision ? [way] : [way, "action"]))
            .toSorted(),
        );
        expect(entries.find((entry) => entry.action === revision)).toMatchObject({
          detail: "hello",
        });
        // The app has no such table: the rows are in the database of the component.
        expect(yield* calls.direct).toBe(0);
        // A typed failure of the component reaches the caller of the app's function.
        expect(yield* calls.record("", "never stored").pipe(Effect.flip)).toContain("EmptyAction");
        expect((yield* calls.recent).length).toBe(entries.length);
        // An action of the app calls the mutation and the query of the component.
        expect(yield* calls.fromAction(revision)).toBe(entries.length + 1);
        // A component gets no variable of the deployment.
        expect(yield* calls.variables("AUDIT-PROBE")).toEqual({ app: revision, component: null });
        // The component knows the caller of the app's function, as the app does.
        expect(yield* whoami(backend, token)).toMatchObject({ subject: "user-1" });
        expect(yield* audited(backend, signedIn).caller).toBe("user-1");
        expect(yield* calls.caller).toBeNull();
        // Nobody outside calls a function of the component.
        const outside = yield* Effect.tryPromise({
          try: () => new ConvexHttpClient(backend.url).query(anyApi.log!.latest!, { limit: 1 }),
          catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
        }).pipe(Effect.flip);
        expect(outside).toContain("log:latest");
        // What the backend says it has mounted.
        const mounted = yield* adminQuery(backend, "_system/frontend/components:list");
        expect(JSON.stringify(mounted)).toContain('"audit"');
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a component that the app defines, the same one under a second name with a job, and a component from npm are pushed together",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("mixed-components", backend));
      yield* ready(backend);
      yield* stack.deploy(
        app("mixed-components", backend, {
          schema: [Messages],
          crons: AppCrons,
          http: AppHttp,
          functions: [...messageFunctions, digest, ...auditFunctions, countMarks, ...hitFunctions],
          components: [Audit, AuditWithJob, Counter],
        }),
      );
      const client = new ConvexHttpClient(backend.url);
      const calls = audited(backend, client);
      // The component from npm and the one of the app answer in one deployment.
      expect(
        yield* Effect.tryPromise((): Promise<number> =>
          client.mutation(anyApi.hits!.hit!, { name: "home" }),
        ),
      ).toBe(1);
      expect(yield* calls.record("mixed", "hello")).toBeNull();
      expect((yield* calls.recent).map((entry) => entry.action)).toEqual(["mixed"]);
      // The job of the second mount runs in that mount: it writes to its own table.
      const marks = yield* Effect.tryPromise((): Promise<number> =>
        client.query(anyApi.marks!.count!, {}),
      ).pipe(
        Effect.repeat({
          until: (count) => count >= 2,
          schedule: Schedule.spaced("1 second"),
          times: 10,
        }),
      );
      expect(marks).toBeGreaterThanOrEqual(2);
      // The two mounts of one definition do not share rows.
      expect((yield* calls.recent).map((entry) => entry.action)).toEqual(["mixed"]);
      const mounted = JSON.stringify(
        yield* adminQuery(backend, "_system/frontend/components:list"),
      );
      for (const name of ["audit", "auditWithJob", "shardedCounter"]) {
        expect(mounted).toContain(`"${name}"`);
      }
      // A failed attempt stores the requested mounts, but the old ones are still live.
      const removal = app(
        "mixed-components",
        backend,
        { functions: hitFunctions, components: [Counter] },
        { inputKey: () => Effect.succeed("remove"), run: () => Effect.die("stopped before push") },
      );
      const failed = yield* stack.deploy(removal).pipe(Effect.exit);
      expect(Exit.isFailure(failed) ? Cause.pretty(failed.cause) : "").toContain(
        "stopped before push",
      );
      expect((yield* calls.recent).map((entry) => entry.action)).toEqual(["mixed"]);
      const plan = yield* stack.plan(removal);
      expect(
        Object.values(plan.resources).find((entry) => entry.resource.Type === "Convex.Functions"),
      ).toMatchObject({
        action: "update",
        deletes: [
          { name: "component audit", type: "Convex.Component" },
          { name: "component auditWithJob", type: "Convex.Component" },
        ],
      });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a module of a component whose Layer reads `Config` at deploy, and a Node.js module in a component, stop the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The constructor of this Layer reads MESSAGE_PREFIX, which Alchemy would set on the deployment.
      const bound = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid-component", {
            backend: NOWHERE,
            components: [Convex.Component("bound", { functions: declaredFunctions })],
          }),
        )
        .pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ MESSAGE_PREFIX: "> " }),
          ),
          Effect.exit,
        );
      expect(Exit.isFailure(bound) ? Cause.pretty(bound.cause) : "").toContain(
        'The Layer for "messages:list" of the component "bound" reads `Config` or binds a resource at deploy (MESSAGE_PREFIX).',
      );

      const node = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid-component", {
            backend: NOWHERE,
            components: [Convex.Component("names", { functions: [camelCaseAction] })],
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(node) ? Cause.pretty(node.cause) : "").toContain(
        'the module "names" of the component "names" runs in Node.js, and Convex runs no Node.js code in a component.',
      );
      yield* stack.destroy();
    }),
  options,
);
