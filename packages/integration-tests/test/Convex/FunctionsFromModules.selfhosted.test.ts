// Deploy served functions, routes, schedules and components to a local Convex backend.
import { pathToFileURL } from "node:url";
import * as Convex from "@alchemy.run/convex";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import { anyApi, makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import { SecureRandom, Signature } from "effect/crypto";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import { Jwk, Jwt } from "effect/jose";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Audit, AuditWithJob } from "./fixtures/effect-modules/src/audit/component.ts";
import { auditFunctions } from "./fixtures/effect-modules/src/audited.ts";
import { authComponents, authFunctions } from "./fixtures/effect-modules/src/convex-auth/auth.ts";
import { addNote, listNotes } from "./fixtures/effect-modules/src/convex-auth/notes.ts";
import { authSchema, createUser } from "./fixtures/effect-modules/src/convex-auth/users.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { digest } from "./fixtures/effect-modules/src/digest.ts";
import { Counter, hitFunctions } from "./fixtures/effect-modules/src/hits.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { whoami as identityQuery } from "./fixtures/effect-modules/src/identity.ts";
import { missing, anotherList, selected, unset } from "./fixtures/effect-modules/src/invalid.ts";
import { countMarks } from "./fixtures/effect-modules/src/marks.ts";
import { messageFunctions } from "./fixtures/effect-modules/src/messages.live.ts";
import { Messages } from "./fixtures/effect-modules/src/messages.ts";
import { camelCase as camelCaseAction } from "./fixtures/effect-modules/src/names.ts";
import { insertRaw as rawMutation } from "./fixtures/effect-modules/src/raw.ts";
import { tillFunctions } from "./fixtures/effect-modules/src/shop/buy.ts";
import { Shop, ShopHttp } from "./fixtures/effect-modules/src/shop/component.ts";
import { countMessages } from "./fixtures/effect-modules/src/stats.ts";
import {
  DeclaredMessages,
  declaredFunctions,
} from "./fixtures/effect-modules/src/variants/declared.ts";
import {
  type SiteBackend as Backend,
  containerFor,
  makeSiteBackend,
  options,
  startBackend,
} from "./selfhosted.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

type WithoutTarget<T> = T extends unknown ? Omit<T, "backend" | "deployment"> : never;
type Push = WithoutTarget<Convex.FunctionsDeclaration>;

/** A default-runtime module, a Node.js module, a module in a folder, and the table. */
const APP = {
  functions: [...messageFunctions, digest, countMessages],
  schema: [Messages],
} satisfies Push;

const REVISIONS = ["first", "second"] as const;

/** `push` can be made from the id of the container, an output that is known only at deploy. */
const app = (
  suffix: string,
  backend: Backend,
  push: Push | ((containerId: Output.Output<string>) => Push),
) =>
  Effect.gen(function* () {
    const container = yield* containerFor(`Backend-${suffix}`, backend);

    yield* Convex.Functions(`Functions-${suffix}`, {
      backend: { url: Output.map(container.id, () => backend.url), adminKey: backend.adminKey },
      ...(typeof push === "function" ? push(container.id) : push),
    });
  });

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
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "both", backend);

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
  "planning follows imports of explicitly declared functions",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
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
      yield* startBackend(stack, "imports", backend);
      const program = app("imports", backend, { functions: [read] });
      const action = () =>
        stack.plan(program).pipe(Effect.map((plan) => plan.resources["Functions-imports"]?.action));
      yield* stack.deploy(program);
      expect(yield* query()).toBe("one");
      yield* fs.writeFileString(dir + "/app/README.md", "unrelated");
      expect(yield* action()).toBe("noop");
      yield* write("two");
      expect(yield* action()).toBe("update");
      yield* stack.deploy(program);
      expect(yield* query()).toBe("two");
      expect(yield* action()).toBe("noop");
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
  "a push strategy generates the site that a Convex router of an app without a folder imports",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      const fs = yield* FileSystem.FileSystem;
      const directory = MODULES_DIR + "/.alchemy";
      yield* fs.makeDirectory(directory, { recursive: true });
      const dir = yield* fs.makeTempDirectoryScoped({ directory, prefix: "strategy-" });
      const file = dir + "/site.ts";
      yield* fs.writeFileString(
        file,
        `
        import * as Convex from "@alchemy.run/convex/Server";
        import { httpActionGeneric, httpRouter } from "convex/server";
        const router = httpRouter();
        router.route({
          path: "/",
          method: "GET",
          handler: httpActionGeneric(async () => new Response((await import("./built.js")).page)),
        });
        export const Site = Convex.http(router, { main: import.meta.url });
      `,
      );
      const { Site } = yield* Effect.promise(
        (): Promise<{ Site: Convex.ServedHttp }> => import(pathToFileURL(file).href),
      );
      const program = (revision: string) =>
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-strategy", backend);
          yield* Convex.Functions("Functions-strategy", {
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
            functions: messageFunctions,
            schema: [Messages],
            http: Site,
          }).pipe(
            Convex.withPushStrategy({
              inputKey: () => Effect.succeed(revision),
              run: Effect.fn(function* (push, { rootDir }) {
                expect(rootDir).toBe(process.cwd());
                yield* fs
                  .writeFileString(dir + "/built.js", `export const page = "${revision}";`)
                  .pipe(Effect.orDie);
                yield* push;
              }),
            }),
          );
        });
      const page = Effect.tryPromise(async () => (await fetch(backend.siteUrl)).text());
      const action = (revision: string) =>
        stack
          .plan(program(revision))
          .pipe(Effect.map((plan) => plan.resources["Functions-strategy"]?.action));

      yield* startBackend(stack, "strategy", backend);
      yield* stack.deploy(program("one"));
      expect(yield* page).toBe("one");
      expect(yield* action("one")).toBe("noop");
      expect(yield* action("two")).toBe("update");
      yield* stack.deploy(program("two"));
      expect(yield* page).toBe("two");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a module whose Layer reads Config in a constructor, schedules an internal mutation, runs functions from an action and fails with a typed error answers",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "declared", backend);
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
  yield* fs.writeFileString(`${rootDir}/package.json`, '{"dependencies":{"convex":"1.51.2"}}');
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
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "schema", backend);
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

test.provider(
  `a cron job runs a mutation, and HTTP routes read and write through functions`,
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "special", backend);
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
  "a declared app with `authKit` is not pushed without the WorkOS variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "authkit", backend);
      const authKit = { redirectUris: ["https://example.com/callback"] };
      const refused = yield* stack
        .deploy(app("authkit", backend, { ...APP, authKit }))
        .pipe(Effect.exit);
      expect(Exit.isFailure(refused) ? Cause.pretty(refused.cause) : "").toContain(
        "AuthKit needs WORKOS_CLIENT_ID and WORKOS_API_KEY",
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
      const noValue = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: NOWHERE,
            functions: [unset],
            env: { ALCHEMY_TEST_UNSET_PREFIX: "> " },
          }),
        )
        .pipe(Effect.exit);
      const told = Exit.isFailure(noValue) ? Cause.pretty(noValue.cause) : "";
      expect(told).toContain('The constructor of the Layer for "messages:add" reads `Config`');
      expect(told).toContain("ALCHEMY_TEST_UNSET_PREFIX");
      expect(told).toContain("To use a value from `env`, read it in the handler.");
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
        "Each entry in `functions` must come from Convex.serve",
      );
      yield* stack.destroy();
    }),
  options,
);

const Signatures = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

/**
 * A key pair of the test: the public key as a JWKS in a `data:` URI, which
 * Convex takes in place of an address, and a signer of tokens.
 */
const makeKeys = Effect.fn(function* (kid: string) {
  const { publicKey, privateKey } = yield* Jwk.generateKeyPair({ algorithm: "RS256", kid });
  const key = yield* Jwk.importPrivate(privateKey, "RS256");
  return {
    jwks: `data:text/plain;charset=utf-8;base64,${Base64.encode(JSON.stringify({ keys: [publicKey] }))}`,
    token: Effect.fn(function* (claims: Jwt.RegisteredClaims) {
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const token = yield* Jwt.sign(Jwt.RegisteredClaims, { ...claims, iat, exp: iat + 600 }, key, {
        typ: "JWT",
      });
      return Redacted.value(token);
    }, Effect.provide(Signatures)),
  };
}, Effect.provide(Signatures));

const AUDIENCE = "alchemy-test";

test.provider(
  "the ordinary functions of Convex Auth sign a user up, in and out, and Effect functions know who it is",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "convex-auth", backend);
      // The address that the backend puts in its tokens, seen from inside the container.
      const origin = "http://127.0.0.1:3210";
      yield* stack.deploy(
        app("convex-auth", backend, {
          functions: [...authFunctions, createUser, addNote, listNotes],
          schema: authSchema,
          components: authComponents,
          env: {
            AUTH_GITHUB_CLIENT_ID: "github-client",
            AUTH_GITHUB_CLIENT_SECRET: Redacted.make("github-secret"),
          },
          auth: {
            providers: [
              {
                type: "customJwt",
                applicationID: "convex-auth",
                issuer: `${origin}/components/auth`,
                jwks: `${origin}/.well-known/jwks.json`,
                algorithm: "ES256",
              },
            ],
          },
        }),
      );

      const call = (name: string, args: Record<string, string>, token?: string) =>
        Effect.tryPromise({
          try: (): Promise<any> => {
            const client = new ConvexHttpClient(backend.url);
            if (token !== undefined) client.setAuth(token);
            return client.mutation(makeFunctionReference<"mutation">(name), args);
          },
          catch: String,
        });
      const notes = (token?: string) =>
        Effect.tryPromise({
          try: (): Promise<any> => {
            const client = new ConvexHttpClient(backend.url);
            if (token !== undefined) client.setAuth(token);
            return client.query(anyApi.notes!.list!, {});
          },
          catch: (cause) => (cause instanceof ConvexError ? cause.data : String(cause)),
        });
      const ada = { username: "ada", password: "correct horse battery" };

      const signedUp = yield* call("auth:signUp", ada);
      yield* call("notes:add", { body: "from Ada" }, signedUp.tokens.accessToken);
      const signedIn = yield* call("auth:signIn", ada);
      const { accessToken, refreshToken } = signedIn.tokens;
      expect(yield* notes(accessToken)).toEqual(["from Ada"]);

      const bob = yield* call("auth:signUp", { ...ada, username: "bob" });
      expect(yield* notes(bob.tokens.accessToken)).toEqual([]);
      expect(yield* notes().pipe(Effect.flip)).toEqual({ _tag: "SignedOut" });
      // The callback is an internal function: only Convex Auth can create a user.
      expect(yield* call("users:create", {}).pipe(Effect.flip)).toContain("users:create");

      // The GitHub component reads its variables, and answers under its own address.
      const github = yield* call("auth:startGithub", { redirectTo: "http://localhost:5173/" });
      const callback = `http://127.0.0.1:3211/oauth/github/callback`;
      expect(Object.fromEntries(new URL(github.redirect).searchParams)).toMatchObject({
        client_id: "github-client",
        redirect_uri: callback,
      });
      const denied = yield* Effect.tryPromise(() =>
        fetch(
          `${backend.siteUrl}/oauth/github/callback?error=access_denied&state=${encodeURIComponent(github.state)}`,
          { redirect: "manual" },
        ),
      );
      expect(denied.headers.get("location")).toContain("access_denied");

      yield* call("auth:signOut", { refreshToken });
      expect(yield* notes(accessToken).pipe(Effect.flip)).toEqual({ _tag: "SignedOut" });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "named props: a package in `node.externalPackages` stays out of the bundle, and the backend installs it for a Node.js action",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "external", backend);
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
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "local-component", backend);
      const calls = audited(backend);
      const keys = yield* makeKeys("test-key");
      for (const [index, revision] of REVISIONS.entries()) {
        const issuer = `https://${revision}.tokens.example.com`;
        const signedIn = new ConvexHttpClient(backend.url);
        signedIn.setAuth(yield* keys.token({ iss: issuer, sub: "user-1", aud: AUDIENCE }));
        yield* stack.deploy(
          app("local-component", backend, (containerId) => ({
            functions: [...auditFunctions, identityQuery],
            components: [Audit],
            auth: {
              providers: [
                {
                  type: "customJwt",
                  issuer: Output.map(containerId, () => issuer),
                  jwks: keys.jwks,
                  algorithm: "RS256",
                  applicationID: AUDIENCE,
                },
              ],
            },
            env: { AUDIT_PROBE: revision },
          })),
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
        expect(
          yield* Effect.tryPromise(() => signedIn.query(anyApi.identity!.whoami!, {})),
        ).toEqual({ subject: "user-1", issuer });
        expect(yield* audited(backend, signedIn).caller).toBe("user-1");
        expect(yield* calls.caller).toBeNull();
        // Nobody outside calls a function of the component.
        const outside = yield* Effect.tryPromise({
          try: () => new ConvexHttpClient(backend.url).query(anyApi.log!.latest!, { limit: 1 }),
          catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
        }).pipe(Effect.flip);
        expect(outside).toContain("log:latest");
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "two mounts keep their data and jobs separate alongside an npm component",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "mixed-components", backend);
      yield* stack.deploy(
        app("mixed-components", backend, {
          functions: [...auditFunctions, countMarks, ...hitFunctions],
          components: [Audit, AuditWithJob, Counter],
        }),
      );
      const client = new ConvexHttpClient(backend.url);
      const calls = audited(backend, client);
      // The component from npm and the one of the app answer in one deployment.
      const hit = Effect.tryPromise({
        try: (): Promise<number> => client.mutation(anyApi.hits!.hit!, { name: "home" }),
        catch: (cause) => String(cause),
      });
      expect(yield* hit).toBe(1);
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
      // A failed attempt stores the requested mounts, but the old ones are still live.
      const removal = app("mixed-components", backend, {
        functions: hitFunctions,
        components: [Counter],
        env: { "INVALID NAME": "rejected" },
      });
      const failed = yield* stack.deploy(removal).pipe(Effect.flip);
      expect(failed._tag).toBe("EnvironmentVariableNameInvalid");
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
      // The app still exports hit after its component is removed.
      yield* stack.deploy(app("mixed-components", backend, { functions: hitFunctions }));
      expect(yield* hit.pipe(Effect.flip)).toContain("shardedCounter");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a component has routes, variables and components of its own, and `api` types the functions of the app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "shop", backend);
      yield* stack
        .deploy(
          app("shop", backend, {
            functions: tillFunctions,
            components: [Shop],
            env: { SHOP_MOTTO: "always open" },
          }),
        )
        .pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SHOP_NAME: "Corner", VAULT_MARK: "#" }),
          ),
        );

      const api = Convex.api<typeof tillFunctions>();
      const client = new ConvexHttpClient(backend.url);
      const sold = yield* Effect.tryPromise(() =>
        client.mutation(api.shop.till.buy, { item: "tea" }),
      );
      expect(sold satisfies number).toBe(1);
      const receipts = yield* Effect.tryPromise(() => client.query(api.shop.till.receipts, {}));
      expect(receipts satisfies ReadonlyArray<string>).toEqual(["#Corner: tea"]);
      const echo = yield* Effect.tryPromise(() => client.query(api.plain.echo, { text: "hi" }));
      expect(echo satisfies string).toBe("hi");
      // @ts-expect-error -- an internal function is not in `api`
      void api.plain.hidden;
      // @ts-expect-error -- `item` is a string
      void (() => client.mutation(api.shop.till.buy, { item: 1 }));

      const orders = yield* Effect.tryPromise(async (): Promise<unknown> =>
        (await fetch(`${backend.siteUrl}/shop/orders`)).json(),
      );
      expect(orders).toEqual({ motto: "always open", orders: ["#Corner: tea"] });
      const posted = yield* Effect.tryPromise(async () =>
        (
          await fetch(`${backend.siteUrl}/shop/orders/green%20tea?size=large`, {
            method: "POST",
            body: "two cups",
          })
        ).text(),
      );
      expect(posted).toBe("green tea, large, two cups");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a component with routes needs an HTTP prefix",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const unmounted = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid-component", {
            backend: NOWHERE,
            components: [Convex.Component("site", { functions: [], http: ShopHttp })],
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(unmounted) ? Cause.pretty(unmounted.cause) : "").toContain(
        'The component "site" has HTTP routes and no address.',
      );
      yield* stack.destroy();
    }),
  options,
);
