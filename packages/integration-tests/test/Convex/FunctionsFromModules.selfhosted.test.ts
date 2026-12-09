// `Convex.Functions` deploys an app that it gets by name: `modules` with
// `Convex.Module` classes, one of the default runtime and one of Node.js, and
// `schema`, `crons`, `http`, `auth`, `components` and `node`, to a
// self-hosted backend in Docker.
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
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
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";
import { Audit, AuditWithJob } from "./fixtures/effect-modules/src/audit/component.ts";
import { AuditedModule } from "./fixtures/effect-modules/src/audited.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { DigestModule } from "./fixtures/effect-modules/src/digest.ts";
import { Counter, HitsModule } from "./fixtures/effect-modules/src/hits.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { IdentityModule } from "./fixtures/effect-modules/src/identity.ts";
import { UnknownFunction } from "./fixtures/effect-modules/src/invalid-crons.ts";
import { ImplementsAnotherModule } from "./fixtures/effect-modules/src/invalid.ts";
import { MarksModule } from "./fixtures/effect-modules/src/marks.ts";
import { MessagesModule } from "./fixtures/effect-modules/src/messages.live.ts";
import { Messages } from "./fixtures/effect-modules/src/messages.ts";
import { NamesModule } from "./fixtures/effect-modules/src/names.ts";
import plainCrons from "./fixtures/effect-modules/src/plain/crons.ts";
import plainSchema from "./fixtures/effect-modules/src/plain/schema.ts";
import { RawModule } from "./fixtures/effect-modules/src/raw.ts";
import { StatsModule } from "./fixtures/effect-modules/src/stats.ts";
import { BarrelModule } from "./fixtures/effect-modules/src/variants/barrel.ts";
import {
  DeclaredMessages,
  DeclaredModule,
} from "./fixtures/effect-modules/src/variants/declared.ts";
import { AnnotatedModule } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

const options = {
  tags: ["local", "provider:convex", "provider:convex:functions"],
  timeout: 300_000,
};

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

const INSTANCE_NAME = "alchemy-push-test";
/** A fixed test secret: 32 bytes, hex. */
const INSTANCE_SECRET = Redacted.make(
  "4361726c4d6172784361726c4d6172784361726c4d6172784361726c4d617278",
);

type Push = Pick<
  Convex.FunctionsDeclaration,
  | "modules"
  | "schema"
  | "crons"
  | "http"
  | "auth"
  | "components"
  | "node"
  | "env"
  | "via"
  | "memo"
  | "rootDir"
>;

/** A default-runtime module, a Node.js module, a module in a folder, and the table. */
const APP = {
  modules: { messages: MessagesModule, digest: DigestModule, "stats/channels": StatsModule },
  schema: [Messages],
} satisfies Push;

const WAYS: ReadonlyArray<"rolldown" | "folder"> = ["rolldown", "folder"];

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
) =>
  Effect.gen(function* () {
    const container = yield* Docker.Container("Backend", {
      name: `alchemy-test-convex-push-modules-${suffix}`,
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
      yield* Convex.Functions(`Functions-${suffix}`, {
        backend: { url: Output.map(container.id, () => backend.url), adminKey: backend.adminKey },
        ...(typeof push === "function" ? push(container.id) : push),
      });
    }
  });

const ready = (backend: Backend) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    yield* client.get(`${backend.url}/version`).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.void : Effect.fail(new Error(`${response.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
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
  "a default-runtime module and a Node.js module are pushed and answer the same with rolldown and with the generated folder",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("both", backend));
      yield* ready(backend);

      // rolldown is the default for `modules`.
      yield* stack.deploy(app("both", backend, APP));
      const rolldown = yield* exercise(backend, "rolldown");
      yield* stack.deploy(app("both", backend, { ...APP, via: "folder" }));
      const folder = yield* exercise(backend, "folder");

      expect(rolldown).toEqual({
        bodies: ["hello"],
        // SHA-256 of "hello", made by `node:crypto` in the Node.js runtime.
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        count: 1,
      });
      expect(folder).toEqual(rolldown);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a module file that imports the package root, and one that holds an annotated stack, are pushed and answer (rolldown)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("root", backend));
      yield* ready(backend);
      yield* stack.deploy(
        app("root", backend, {
          ...APP,
          modules: { ...APP.modules, barrel: BarrelModule, annotated: AnnotatedModule },
        }),
      );
      const client = new ConvexHttpClient(backend.url);
      expect(yield* Effect.tryPromise(() => client.query(anyApi.barrel!.ping!, {}))).toBe("pong");
      expect(yield* Effect.tryPromise(() => client.query(anyApi.annotated!.hello!, {}))).toBe(
        "hello",
      );
      expect((yield* exercise(backend, "root")).count).toBe(1);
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
  "a module whose Layer reads Config in a constructor, schedules an internal mutation, runs functions from an action and fails with a typed error answers (rolldown and folder)",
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

      for (const via of WAYS) {
        // Each way has its own prefix and channel, so the second push must replace the first.
        const prefix = `${via}> `;
        yield* stack.deploy(
          app("declared", backend, {
            modules: { messages: DeclaredModule },
            schema: [DeclaredMessages],
            env: { MESSAGE_PREFIX: prefix },
            via,
          }),
        );
        const id: string = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.messages!.add!, { channel: via, body: "hello" }),
        );
        // The constructor read MESSAGE_PREFIX from the deployment's variables.
        expect(yield* list(via)).toMatchObject([{ _id: id, channel: via, body: `${prefix}hello` }]);
        // `add` scheduled the internal `markDelivered`, which runs after the insert commits.
        const delivered = yield* list(via).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (rows) => rows[0]?.delivered === true,
            times: 40,
          }),
        );
        expect(delivered[0]?.delivered).toBe(true);
        // The action runs the query and the mutation.
        const count: number = yield* Effect.tryPromise(() =>
          client.action(anyApi.messages!.summarize!, { channel: via }),
        );
        expect(count).toBe(1);
        expect((yield* list(via)).map((row) => row.body)).toContain(`${prefix}1 messages`);
        // A typed failure reaches the caller as a ConvexError with the encoded value.
        const failure = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.messages!.add!, { channel: "", body: "x" }),
        ).pipe(Effect.flip);
        expect(String(failure.cause)).toContain("EmptyChannel");
      }
      // The folder that was pushed stays on disk, and is a whole Convex app.
      expect(
        (yield* fs.readDirectory(
          `${MODULES_DIR}/.alchemy/convex/Functions-declared/app/convex`,
        )).toSorted(),
      ).toEqual(["messages.ts", "schema.ts"]);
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

      const withRaw = { ...APP, modules: { ...APP.modules, raw: RawModule } };
      const views: Array<unknown> = [];
      for (const via of WAYS) {
        yield* stack.deploy(app("schema", backend, { ...withRaw, via }));
        // The query of `messages:list` reads by the index `by_channel`.
        expect((yield* exercise(backend, `schema-${via}`)).bodies).toEqual(["hello"]);
        // The backend refuses a document that the schema does not allow.
        const refused = yield* insertRaw(backend).pipe(Effect.flip);
        yield* Effect.sync(() => console.log(`REFUSED ${via} ${JSON.stringify(refused)}`));
        expect(refused).toContain("does not match the schema");
        expect(refused).toContain("channel");
        views.push(yield* activeSchema(backend));
      }

      // The same table as a schema module that is bundled from code.
      yield* stack.deploy(app("schema", backend, yield* handWrittenSchema));
      const fromCode = yield* activeSchema(backend);
      yield* Effect.sync(() => console.log(`ACTIVE SCHEMA ${JSON.stringify(fromCode)}`));
      expect(fromCode).not.toBe(null);
      expect(views).toEqual([fromCode, fromCode]);

      // Without a schema the same write passes. Then the schema comes back,
      // and the backend refuses the push for the document that is there.
      yield* stack.deploy(app("schema", backend, { modules: { raw: RawModule } }));
      expect(yield* activeSchema(backend)).toBe(null);
      expect(yield* insertRaw(backend)).toBe(null);
      const exit = yield* stack.deploy(app("schema", backend, withRaw)).pipe(Effect.exit);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      yield* Effect.sync(() =>
        console.log(`PUSH REFUSED ${JSON.stringify(message.slice(0, 600))}`),
      );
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

for (const via of WAYS) {
  test.provider(
    `a cron job runs a mutation, and HTTP routes read and write through functions (${via})`,
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const backend = yield* makeBackend;
        yield* stack.deploy(app(`special-${via}`, backend));
        yield* ready(backend);
        yield* stack.deploy(
          app(`special-${via}`, backend, { ...APP, crons: AppCrons, http: AppHttp, via }),
        );

        // The job `tick` adds a message to the channel `cron` each second.
        const ticks = yield* listed(backend, "cron").pipe(
          Effect.flatMap((rows) =>
            rows.length >= 2 ? Effect.succeed(rows) : Effect.fail(new Error(`${rows.length}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
        );
        expect(ticks.every((row) => row.body === "tick")).toBe(true);
        // The job `weekly` has not run. The backend read `0 9 * * MON` as
        // Monday at 09:00 UTC: the dashboard's query gives the next time.
        expect(yield* listed(backend, "weekly")).toEqual([]);
        const answer = yield* adminQuery(backend, "_system/frontend/listCronJobs");
        const { value: jobs } = yield* Schema.decodeUnknownEffect(CronJobs)(answer);
        expect(jobs.map((job) => job.name).toSorted()).toEqual(["tick", "weekly"]);
        const next = jobs.find((job) => job.name === "weekly")?.nextRun.nextTs ?? "0";
        const monday = new Date(Number(BigInt(next) / 1_000_000n));
        expect([monday.getUTCDay(), monday.getUTCHours(), monday.getUTCMinutes()]).toEqual([
          1, 9, 0,
        ]);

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
}

const NOWHERE = { url: "http://127.0.0.1:9", adminKey: Redacted.make("not-a-key") };

test.provider(
  "a cron job for a function that no module serves stops the deploy and names the job and the function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // Written next to `modules` it is a type error. So the props reach the
      // resource by a type that does not know the modules.
      const push: Push = { ...APP, crons: UnknownFunction };
      const exit = yield* stack
        .deploy(Convex.Functions("Functions-invalid-cron", { backend: NOWHERE, ...push }))
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      expect(message).toContain("InvalidConvexProject");
      expect(message).toContain(
        'The cron job "haunt" runs "ghost:run", and no module in `modules` lists that function.',
      );
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a Layer that implements a function of another module, and an HTTP class in `modules`, stop the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The Layer is built at deploy, so the fault is found before any push.
      const exit = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: NOWHERE,
            modules: { messages: ImplementsAnotherModule },
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      expect(message).toContain("InvalidConvexProject");
      expect(message).toContain(
        'The Layer of the module "messages" implements "stats:count", which the module does not list.',
      );

      // The types refuse it, and a deploy without type check refuses it too.
      const routes = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: NOWHERE,
            modules: {
              messages: MessagesModule,
              // @ts-expect-error the HTTP class is not a module of functions
              routes: AppHttp,
            },
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(routes) ? Cause.pretty(routes.cause) : "").toContain(
        '`modules` holds under "routes" a value that is not made with `Convex.Module` or `Convex.moduleFile`. Pass the HTTP routes as `http`.',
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
  "named props: a token of the custom JWT provider in `auth` gives the identity, and no token, another issuer or another key gives none (rolldown and folder)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("auth", backend));
      yield* ready(backend);
      const keys = makeKeys("test-key");
      const stranger = makeKeys("test-key");
      const push =
        (issuer: string, via: "rolldown" | "folder", env: Record<string, string>) =>
        (containerId: Output.Output<string>): Push => ({
          modules: { identity: IdentityModule },
          auth: {
            providers: [
              {
                type: "customJwt",
                // A value that is known only at deploy, as the output of another resource.
                issuer: Output.map(containerId, () => issuer),
                // The backend reads the key set from the deployment's variable.
                jwks: Convex.environmentVariable("AUTH_JWKS"),
                algorithm: "RS256",
                applicationID: AUDIENCE,
              },
            ],
          },
          env,
          via,
        });

      // The backend evaluates `process.env.AUTH_JWKS`. Without the variable it refuses the push.
      const exit = yield* stack
        .deploy(app("auth", backend, push("https://none.tokens.example.com", "rolldown", {})))
        .pipe(Effect.exit);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      yield* Effect.sync(() =>
        console.log(`AUTH PUSH REFUSED ${JSON.stringify(message.slice(0, 500))}`),
      );
      expect(message).toContain("AUTH_JWKS");

      // Each way gets an issuer of its own, so the second push must replace the first config.
      for (const via of WAYS) {
        const issuer = `https://${via}.tokens.example.com`;
        yield* stack.deploy(app("auth", backend, push(issuer, via, { AUTH_JWKS: keys.jwks })));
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
        yield* Effect.sync(() => console.log(`WHOAMI ${via} ${JSON.stringify(answers)}`));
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

      // No `via`: the option needs Convex's bundler, so the push goes through the folder.
      yield* stack.deploy(
        app("external", backend, {
          modules: { names: NamesModule },
          node: { externalPackages: ["camelcase"] },
        }),
      );
      expect(yield* camelCase).toBe("externalPackagesWork");

      // The Node.js version of `convex.json` reaches the backend with both builders.
      for (const via of WAYS) {
        const exit = yield* stack
          .deploy(
            app("external", backend, {
              modules: { names: NamesModule },
              node: { nodeVersion: "22" },
              via,
            }),
          )
          .pipe(Effect.exit);
        const outcome = Exit.isFailure(exit)
          ? Cause.pretty(exit.cause).slice(0, 500)
          : yield* camelCase;
        yield* Effect.sync(() => console.log(`NODE VERSION ${via} ${JSON.stringify(outcome)}`));
      }

      // Alchemy's bundler does not leave a package out, and says so.
      const refused = yield* stack
        .deploy(
          app("external", backend, {
            modules: { names: NamesModule },
            node: { externalPackages: ["camelcase"] },
            via: "rolldown",
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(refused) ? Cause.pretty(refused.cause) : "").toContain(
        '`via: "rolldown"` cannot push `node.externalPackages`: only Convex\'s bundler does that.',
      );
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
      // No `via`: an app with components goes through the folder and Convex's bundler.
      yield* stack.deploy(
        app("components", backend, {
          modules: { hits: HitsModule },
          components: { shardedCounter: Counter },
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
      yield* Effect.sync(() => console.log(`COMPONENTS ${JSON.stringify(mounted)}`));
      expect(JSON.stringify(mounted)).toContain("shardedCounter");

      // A push without the component passes: no module says which components
      // it calls. The function then fails when it is called.
      yield* stack.deploy(app("components", backend, { modules: { hits: HitsModule } }));
      const unmounted = yield* hit("home").pipe(Effect.flip);
      yield* Effect.sync(() => console.log(`WITHOUT COMPONENT ${JSON.stringify(unmounted)}`));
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
  "a component that the app defines has its own table, and the app writes and reads it only through the declared functions of the component (rolldown and folder)",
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

      for (const [index, via] of WAYS.entries()) {
        yield* stack.deploy(
          app("local-component", backend, {
            modules: { audited: AuditedModule, identity: IdentityModule },
            components: { audit: Audit },
            auth: {
              providers: [
                {
                  type: "customJwt",
                  issuer,
                  jwks: Convex.environmentVariable("AUTH_JWKS"),
                  algorithm: "RS256",
                  applicationID: AUDIENCE,
                },
              ],
            },
            env: { AUDIT_PROBE: via, AUTH_JWKS: keys.jwks },
            via,
          }),
        );
        // A mutation of the app appends through the component, in its own transaction.
        expect(yield* calls.record(via, "hello")).toBeNull();
        const entries = yield* calls.recent;
        // The second push kept what the first one wrote: the component is the same one for both builders.
        expect(entries.map((entry) => entry.action).toSorted()).toEqual(
          WAYS.slice(0, index + 1)
            // Each earlier way also wrote one entry from its action, below.
            .flatMap((way) => (way === via ? [way] : [way, "action"]))
            .toSorted(),
        );
        expect(entries.find((entry) => entry.action === via)).toMatchObject({ detail: "hello" });
        // The app has no such table: the rows are in the database of the component.
        expect(yield* calls.direct).toBe(0);
        // A typed failure of the component reaches the caller of the app's function.
        expect(yield* calls.record("", "never stored").pipe(Effect.flip)).toContain("EmptyAction");
        expect((yield* calls.recent).length).toBe(entries.length);
        // An action of the app calls the mutation and the query of the component.
        expect(yield* calls.fromAction(via)).toBe(entries.length + 1);
        // A component gets no variable of the deployment.
        expect(yield* calls.variables("AUDIT_PROBE")).toEqual({ app: via, component: null });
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
        yield* Effect.sync(() => console.log(`LOCAL COMPONENT ${via} ${JSON.stringify(mounted)}`));
        expect(JSON.stringify(mounted)).toContain('"audit"');
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a component that the app defines, the same one under a second name with a job, and a component from npm are pushed together through the generated folder, with a warning",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("mixed-components", backend));
      yield* ready(backend);
      const warnings: Array<string> = [];
      const capture = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warnings.push(JSON.stringify(message));
      });
      // No `via`: the component from npm needs Convex's bundler.
      yield* stack
        .deploy(
          app("mixed-components", backend, {
            modules: { audited: AuditedModule, marks: MarksModule, hits: HitsModule },
            components: { audit: Audit, auditWithJob: AuditWithJob, shardedCounter: Counter },
          }),
        )
        .pipe(Effect.provide(Logger.layer([capture], { mergeWithExisting: true })));
      expect(warnings.join("\n")).toContain(
        "Functions-mixed-components: `components` from a package need Convex's bundler, so this push goes through a generated folder and not through Alchemy's bundler.",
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
        Effect.flatMap((count) =>
          count >= 2 ? Effect.succeed(count) : Effect.fail(new Error(`${count}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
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
            components: {
              bound: Convex.Component()("bound", { modules: { messages: DeclaredModule } }),
            },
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
        'The Layer of the module "messages" of the component "bound" reads `Config` or binds a resource at deploy (MESSAGE_PREFIX).',
      );

      const node = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid-component", {
            backend: NOWHERE,
            components: {
              names: Convex.Component()("names", { modules: { names: NamesModule } }),
            },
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

const plainFile = (name: string) =>
  import.meta.resolve(`./fixtures/effect-modules/src/plain/${name}.ts`);

/** Hand-written Convex files, with no class and no Layer: Convex's own functions, schema, jobs and router. */
const PLAIN = {
  schema: plainSchema,
  crons: plainCrons,
  modules: {
    notes: Convex.moduleFile(plainFile("notes")),
    hash: Convex.moduleFile(plainFile("hash"), { runtime: "node" }),
    record: Convex.moduleFile(plainFile("record"), {
      record: "default",
      functions: ["add", "count", "delete"],
    }),
  },
  http: Convex.moduleFile(plainFile("http")),
} satisfies Push;

for (const via of WAYS) {
  test.provider(
    `files that already hold Convex functions are pushed without a class and answer: a hand-written file, a Node.js file, an object of functions, the HTTP router, and Convex's own schema and jobs (${via})`,
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const backend = yield* makeBackend;
        yield* stack.deploy(app(`files-${via}`, backend));
        yield* ready(backend);
        yield* stack.deploy(app(`files-${via}`, backend, { ...PLAIN, via }));

        const client = new ConvexHttpClient(backend.url);
        const refused = <A>(call: () => Promise<A>) =>
          Effect.tryPromise({
            try: call,
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }).pipe(Effect.flip);

        // Each named export of the hand-written file is a function.
        const id: string = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.notes!.add!, { topic: via, text: "one" }),
        );
        expect(typeof id).toBe("string");
        const list = Effect.tryPromise((): Promise<ReadonlyArray<string>> =>
          client.query(anyApi.notes!.list!, { topic: via }),
        );
        expect(yield* list).toEqual(["one"]);
        // An internal function is not public, as in a `convex/` folder.
        expect(
          yield* refused(() => client.mutation(anyApi.notes!.stamp!, { topic: via })),
        ).toContain("Could not find public function for 'notes:stamp'");

        // The Node.js action reads through the query of the other file.
        const hash: string = yield* Effect.tryPromise(() =>
          client.action(anyApi.hash!.sha256!, { topic: via }),
        );
        expect(hash).toBe(createHash("sha256").update("one").digest("hex"));

        // The functions of the object, each under its name. The one that the stack does not name is absent.
        yield* Effect.tryPromise(() =>
          client.mutation(anyApi.record!.add!, { topic: via, text: "two" }),
        );
        const count = Effect.tryPromise((): Promise<number> =>
          client.query(anyApi.record!.count!, { topic: via }),
        );
        expect(yield* count).toBe(2);
        expect(yield* refused(() => client.query(anyApi.record!.hidden!, {}))).toContain(
          "Could not find public function for 'record:hidden'",
        );

        // Convex's own schema is the active one, and the backend enforces it.
        expect(JSON.stringify(yield* activeSchema(backend))).toContain("by_topic");
        expect(
          yield* refused(() => client.mutation(anyApi.notes!.addNumber!, { topic: via })),
        ).toContain("does not match the schema");

        // Convex's own router, on the address where the backend serves HTTP actions.
        const got = yield* Effect.tryPromise(async () => {
          const response = await fetch(`${backend.siteUrl}/notes/${via}`);
          return { status: response.status, body: await response.text() };
        });
        expect(got).toEqual({ status: 200, body: JSON.stringify(["one", "two"]) });

        // Every job of Convex's own list is there, and the one of each second runs.
        const answer = yield* adminQuery(backend, "_system/frontend/listCronJobs");
        const { value: jobs } = yield* Schema.decodeUnknownEffect(CronJobs)(answer);
        expect(jobs.map((job) => job.name).toSorted()).toEqual([
          "by expression",
          "each day",
          "each hour",
          "each month",
          "each second",
          "each week",
        ]);
        const stamps = yield* Effect.tryPromise((): Promise<ReadonlyArray<string>> =>
          client.query(anyApi.notes!.list!, { topic: "second" }),
        ).pipe(
          Effect.flatMap((rows) =>
            rows.length >= 2 ? Effect.succeed(rows) : Effect.fail(new Error(`${rows.length}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
        );
        expect(stamps.every((text) => text === "stamp")).toBe(true);

        // A reserved word as the name of a function.
        const deleted: number = yield* Effect.tryPromise(() =>
          client.mutation(anyApi.record!.delete!, { topic: via }),
        );
        expect(deleted).toBe(2);
        expect(yield* count).toBe(0);
        yield* stack.destroy();
      }),
    options,
  );
}
