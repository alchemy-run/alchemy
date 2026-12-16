import * as Convex from "@alchemy.run/convex";
import { fromDeployment } from "@alchemy.run/convex/Credentials";
import { mintAdminKey } from "@alchemy.run/convex/internal/adminKey";
import { buildPushRequest } from "@alchemy.run/convex/internal/bundle/pushRequest";
import { blockingIndexes, droppedIndexes } from "@alchemy.run/convex/internal/schemaChecks";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as deployments from "@distilled.cloud/convex/deployment";
import * as Push from "@distilled.cloud/convex/unstable/functions";
import { RemovalPolicy, renamedFrom } from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { State } from "alchemy/State/State";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";
import {
  addExternalPackage,
  convexCli,
  EFFECT_FIXTURE_DIR,
  PUSH_REQUEST_FIXTURE_DIR,
  scratchApp,
} from "./support.ts";

// A self-hosted backend in Docker, so the push path runs on this machine with
// no cloud account: the push requests, variable ordering, rollback and ownership.

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

const options = {
  tags: ["local", "provider:convex", "provider:convex:functions"],
  timeout: 120_000,
};

const INSTANCE_NAME = "alchemy-push-test";
/** A fixed test secret: 32 bytes, hex. */
const INSTANCE_SECRET = Redacted.make(
  "4361726c4d6172784361726c4d6172784361726c4d6172784361726c4d617278",
);

interface Backend {
  readonly url: string;
  readonly adminKey: Redacted.Redacted<string>;
  readonly port: number;
}

const makeBackend = Effect.gen(function* () {
  const port = yield* findAvailablePort();
  const adminKey = yield* mintAdminKey({
    instanceName: INSTANCE_NAME,
    instanceSecret: INSTANCE_SECRET,
  });
  return { url: `http://127.0.0.1:${port}`, adminKey, port } satisfies Backend;
});

const app = (
  suffix: string,
  backend: Backend,
  functions?: {
    rootDir: string;
    env?: Record<string, string | Redacted.Redacted<string>>;
    adopting?: boolean;
    /** Another address of the same backend, such as a proxy in front of it. */
    url?: string;
    allowUnstagingSchema?: boolean;
    skipLargeIndexesCheck?: boolean;
    strategy?: Convex.PushStrategy;
  },
) =>
  Effect.gen(function* () {
    const container = yield* Docker.Container(`Backend-${suffix}`, {
      image: BACKEND_IMAGE,
      environment: { INSTANCE_NAME, INSTANCE_SECRET },
      ports: [{ external: backend.port, internal: 3210 }],
      start: true,
    });
    if (functions !== undefined) {
      const resource = Convex.Functions("Functions", {
        // Through the container, so the push waits for it and destroy removes
        // the variables before the container goes.
        backend: {
          url: Output.map(container.id, () => functions.url ?? backend.url),
          adminKey: backend.adminKey,
        },
        rootDir: functions.rootDir,
        env: functions.env,
        allowUnstagingSchema: functions.allowUnstagingSchema,
        skipLargeIndexesCheck: functions.skipLargeIndexesCheck,
      }).pipe(adopt(functions.adopting ?? false));
      yield* functions.strategy
        ? resource.pipe(Convex.withPushStrategy(functions.strategy))
        : resource;
    }
  });

const ready = (backend: Backend) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(`${backend.url}/version`)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
  });

/** Deploys the container alone, and waits for the backend to answer. */
const startBackend = (
  stack: { deploy: (program: ReturnType<typeof app>) => Effect.Effect<unknown, unknown> },
  suffix: string,
  backend: Backend,
) =>
  Effect.gen(function* () {
    yield* stack.deploy(app(suffix, backend));
    yield* ready(backend);
  });

const variables = (backend: Backend) =>
  deployments.listEnvironmentVariables({}).pipe(
    Effect.provide(fromDeployment({ url: backend.url, token: backend.adminKey })),
    Effect.map((response) => response.environmentVariables),
  );

const hello = (backend: Backend) =>
  Effect.tryPromise(() => new ConvexHttpClient(backend.url).query(anyApi.hello!.get!, {}));

const READS_AUTH_DOMAIN = `export default { providers: [{ domain: process.env.AUTH_DOMAIN, applicationID: "convex" }] };\n`;

/** Makes the backend refuse the app once TOKEN is set, with an error that repeats its value. */
const breakApp = Effect.fn(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(rootDir, "convex/hello.ts");
  yield* fs.writeFileString(
    file,
    `${yield* fs.readFileString(file)}if (process.env.TOKEN !== undefined) throw new Error("refused with " + process.env.TOKEN + " and " + process.env.OLD);\n`,
  );
});

const START_PUSH = "/api/deploy2/start_push";
const FINISH_PUSH = "/api/deploy2/finish_push";
const EVALUATE_SCHEMA = "/api/deploy2/evaluate_schema";

/**
 * Forward pushes to a real backend. Tests can interrupt the reply after a
 * commit, route evaluation to a missing endpoint or interleave another writer.
 */
const lossyProxy = (backend: Backend, beforeWait?: () => Promise<unknown>) =>
  Effect.gen(function* () {
    const editMode = deployments
      .updateEnvironmentVariables({ changes: [{ name: "MODE", value: "theirs" }] })
      .pipe(
        Effect.provide(fromDeployment({ url: backend.url, token: backend.adminKey })),
        Effect.provide(FetchHttpClient.layer),
      );
    const state: {
      nextBackend?: Backend;
      loseWriteReply?: boolean;
      nullWait?: boolean;
      startBody?: string;
      commitAnswer?: () => Response;
      changeVariableBeforeStart?: boolean;
      changeVariableBeforeCommit?: boolean;
      changeVariableAfterCommit?: boolean;
      refuseSchemaEvaluation?: boolean;
    } = {};
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          hostname: "127.0.0.1",
          fetch: async (request) => {
            const { pathname, search } = new URL(request.url);
            const destination = pathname.startsWith("/instance-1/")
              ? backend
              : (state.nextBackend ?? backend);
            const route =
              state.refuseSchemaEvaluation && pathname === EVALUATE_SCHEMA
                ? "/api/deploy2/missing"
                : pathname;
            if (pathname === "/api/deploy2/wait_for_schema") await beforeWait?.();
            const headers = new Headers();
            for (const name of ["content-type", "authorization"]) {
              const value = request.headers.get(name);
              if (value !== null) headers.set(name, value);
            }
            if (pathname === START_PUSH) state.startBody = await request.clone().text();
            if (
              (state.changeVariableBeforeStart && pathname === START_PUSH) ||
              (state.changeVariableBeforeCommit && pathname === FINISH_PUSH)
            )
              await Effect.runPromise(editMode);
            const path = route.replace(/^\/instance-\d+\//, "/");
            const answer = await fetch(`${destination.url}${path}${search}`, {
              method: request.method,
              headers,
              body: request.method === "GET" ? undefined : await request.arrayBuffer(),
            });
            const body = await answer.arrayBuffer();
            if (state.changeVariableAfterCommit && pathname === FINISH_PUSH && answer.ok)
              await Effect.runPromise(editMode);
            if (state.nullWait && path === "/api/deploy2/wait_for_schema")
              return Response.json(null);
            if (
              state.loseWriteReply &&
              path === "/api/v1/update_environment_variables" &&
              answer.ok
            ) {
              state.loseWriteReply = false;
              return Response.json({ code: "BadGateway", message: "lost reply" }, { status: 502 });
            }
            return state.commitAnswer && pathname === FINISH_PUSH && answer.ok
              ? state.commitAnswer()
              : new Response(body, {
                  status: answer.status,
                  headers: { "content-type": answer.headers.get("content-type") ?? "text/plain" },
                });
          },
        }),
      ),
      (server) => Effect.sync(() => void server.stop(true)),
    );
    return {
      url: `http://127.0.0.1:${server.port}`,
      state,
    };
  });

test.provider(
  "pushes to a self-hosted backend and a query answers",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-push");
      yield* startBackend(stack, "push", backend);
      yield* stack.deploy(app("push", backend, { rootDir, env: { MODE: "one" } }));
      expect(yield* hello(backend)).toBe("hello from the fixture");
      expect((yield* variables(backend)).MODE).toBe("one");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "functions declared with Effect Schema and served from Layers are pushed and answer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-effect", EFFECT_FIXTURE_DIR);
      yield* startBackend(stack, "effect", backend);
      yield* stack.deploy(app("effect", backend, { rootDir, env: { MESSAGE_PREFIX: "> " } }));
      const client = new ConvexHttpClient(backend.url);
      const id: unknown = yield* Effect.tryPromise(() =>
        client.mutation(anyApi.messages!.add!, { channel: "general", body: "hello" }),
      );
      const listed: unknown = yield* Effect.tryPromise(() =>
        client.query(anyApi.messages!.list!, { channel: "general" }),
      );
      expect(listed).toMatchObject([{ _id: id, channel: "general", body: "> hello" }]);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "one deploy stops reading a variable and drops it (self-hosted)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-drop");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const authConfig = path.join(rootDir, "convex/auth.config.ts");
      yield* fs.writeFileString(authConfig, READS_AUTH_DOMAIN);
      yield* startBackend(stack, "drop", backend);
      yield* stack.deploy(
        app("drop", backend, { rootDir, env: { AUTH_DOMAIN: "https://accounts.google.com" } }),
      );

      yield* fs.writeFileString(authConfig, "export default { providers: [] };\n");
      const plan = yield* stack.plan(app("drop", backend, { rootDir }));
      expect(
        Object.values(plan.resources).find((entry) => entry.resource.Type === "Convex.Functions"),
      ).toMatchObject({
        action: "update",
        deletes: [{ name: "environment variable AUTH_DOMAIN", type: "Convex.EnvironmentVariable" }],
      });
      yield* stack.deploy(app("drop", backend, { rootDir }));
      expect(yield* variables(backend)).not.toHaveProperty("AUTH_DOMAIN");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a rejected environment write keeps its error tag without exposing auth diagnostics",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("rejected-env");
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        (yield* Path.Path).join(rootDir, "convex/auth.config.ts"),
        'if (process.env.MODE && process.env.MODE !== "ok") throw new Error(process.env.MODE); export default { providers: [] };',
      );
      yield* startBackend(stack, "reject", backend);
      const deploy = (value: string) =>
        stack.deploy(app("reject", backend, { rootDir, env: { MODE: Redacted.make(value) } }));
      yield* deploy("ok");
      const error = yield* deploy("synthetic-private-value").pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "BadRequest" });
      expect(String(error) + JSON.stringify(error)).not.toContain("synthetic-private-value");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "cleanup blocked by auth remains in the plan and a revert removes the new variable",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("pending-cleanup");
      yield* (yield* FileSystem.FileSystem).writeFileString(
        (yield* Path.Path).join(rootDir, "convex/auth.config.ts"),
        READS_AUTH_DOMAIN,
      );
      yield* startBackend(stack, "cleanup", backend);
      const original = app("cleanup", backend, {
        rootDir,
        env: { AUTH_DOMAIN: "https://example.org" },
      });
      const changed = app("cleanup", backend, { rootDir, env: { NEW: "added" } });
      yield* stack.deploy(original);
      yield* stack.deploy(changed);
      expect(yield* variables(backend)).toMatchObject({
        NEW: "added",
        AUTH_DOMAIN: "https://example.org",
      });
      expect((yield* stack.plan(changed)).resources.Functions).toMatchObject({
        action: "update",
        deletes: [{ name: "environment variable AUTH_DOMAIN" }],
      });
      yield* stack.deploy(original);
      expect(yield* variables(backend)).not.toHaveProperty("NEW");
      expect((yield* stack.plan(original)).resources.Functions).toMatchObject({ action: "noop" });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a concurrent edit survives a multi-push removal and its retry",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("edited-removal");
      yield* startBackend(stack, "edited", backend);
      yield* stack.deploy(
        app("edited", backend, { rootDir, env: { MODE: "ours", OLD: "remove" } }),
      );
      const strategy: Convex.PushStrategy = {
        inputKey: () => Effect.succeed("edit"),
        run: (push) =>
          Effect.gen(function* () {
            yield* push;
            yield* deployments
              .updateEnvironmentVariables({ changes: [{ name: "MODE", value: "edited" }] })
              .pipe(Effect.provide(fromDeployment({ url: backend.url, token: backend.adminKey })));
            yield* push;
          }),
      };
      const failed = yield* stack
        .deploy(app("edited", backend, { rootDir, strategy }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "ConcurrentPush" });
      expect(yield* variables(backend)).toMatchObject({ MODE: "edited", OLD: "remove" });

      const retry = app("edited", backend, { rootDir });
      yield* stack.deploy(retry);
      const current = yield* variables(backend);
      expect(current.MODE).toBe("edited");
      expect(current).not.toHaveProperty("OLD");
      expect((yield* stack.plan(retry)).resources.Functions).toMatchObject({ action: "noop" });
      const refused = yield* stack
        .deploy(app("edited", backend, { rootDir, env: { MODE: "ours" } }))
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "VariablesOwnedBySomeoneElse", names: ["MODE"] });
      expect((yield* variables(backend)).MODE).toBe("edited");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a failed push puts the variables back (self-hosted)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-rollback");
      yield* startBackend(stack, "rollback", backend);
      const proxy = yield* lossyProxy(backend);
      const retired = "previous-test-value";
      const secret = "123456";
      const deploy = (env: Record<string, string | Redacted.Redacted<string>>) =>
        stack.deploy(app("rollback", backend, { url: proxy.url, rootDir, env }));
      yield* deploy({ MODE: "one", OLD: Redacted.make(retired) });

      yield* breakApp(rootDir);
      const changes = { MODE: "two", TOKEN: Redacted.make(secret) };
      const failed = yield* deploy(changes).pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
      const text = `${String(failed)} ${JSON.stringify(failed)}`;
      // The backend's answer repeats the value, and the error text must not.
      expect(text).toContain("refused with [REDACTED] and [REDACTED]");
      expect(text).not.toContain(retired);
      expect(text).not.toContain(secret);
      expect(text).not.toContain(Redacted.value(backend.adminKey).split("|")[1]);
      const after = yield* variables(backend);
      expect(after.MODE).toBe("one");
      expect(after).not.toHaveProperty("TOKEN");
      proxy.state.changeVariableBeforeStart = true;
      const concurrent = yield* deploy(changes).pipe(Effect.flip);
      expect(concurrent).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
      const current = yield* variables(backend);
      expect(current.MODE).toBe("theirs");
      expect(current).not.toHaveProperty("TOKEN");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a schema that existing documents do not match fails the push and puts the variables back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-schema");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* startBackend(stack, "schema", backend);
      yield* stack.deploy(app("schema", backend, { rootDir, env: { MODE: "one" } }));
      // The backend's answer quotes the document that does not match.
      const secret = "s3cr3t-value-456";
      yield* Effect.tryPromise(() =>
        new ConvexHttpClient(backend.url).mutation(anyApi.messages!.add!, { body: secret }),
      );

      const schema = path.join(rootDir, "convex/schema.ts");
      yield* fs.writeFileString(
        schema,
        (yield* fs.readFileString(schema)).replace("body: v.string()", "body: v.number()"),
      );
      const failed = yield* stack
        .deploy(app("schema", backend, { rootDir, env: { MODE: "two" } }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "SchemaValidationFailed", tableName: "messages" });
      const text = `${String(failed)} ${JSON.stringify(failed)}`;
      expect(text).not.toContain(secret);
      expect(text).toContain("messages");
      const after = yield* variables(backend);
      expect(after.MODE).toBe("one");
      expect(after).not.toHaveProperty("TOKEN");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a lost or malformed commit answer leaves the variables as they are",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-unknown");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const proxy = yield* lossyProxy(backend);
      yield* startBackend(stack, "unknown", backend);
      yield* stack.deploy(
        app("unknown", backend, { rootDir, env: { MODE: "one" }, url: proxy.url }),
      );

      const file = path.join(rootDir, "convex/hello.ts");
      const original = yield* fs.readFileString(file);
      for (const [mode, answer] of [
        ["lost", () => Response.error()],
        ["malformed", () => Response.json({})],
      ] as const) {
        yield* fs.writeFileString(file, original.replace("hello from the fixture", mode));
        proxy.state.commitAnswer = answer;
        const update = app("unknown", backend, {
          rootDir,
          env: { MODE: mode, ADDED: "new" },
          url: proxy.url,
        });
        const failed = yield* stack.deploy(update).pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "PushOutcomeUnknown" });
        // Convex committed the push, so the new code needs the new value.
        expect(yield* hello(backend)).toBe(mode);
        expect((yield* variables(backend)).MODE).toBe(mode);
        delete proxy.state.commitAnswer;
        yield* stack.deploy(update);
        yield* fs.writeFileString(file, original);
        yield* stack.deploy(
          app("unknown", backend, { rootDir, env: { MODE: "one" }, url: proxy.url }),
        );
        expect((yield* variables(backend)).ADDED).toBeUndefined();
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a concurrent write to the same variable survives the failed push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-race");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const proxy = yield* lossyProxy(backend);
      yield* startBackend(stack, "race", backend);
      yield* stack.deploy(app("race", backend, { rootDir, env: { MODE: "one" }, url: proxy.url }));

      const file = path.join(rootDir, "convex/hello.ts");
      yield* fs.writeFileString(
        file,
        (yield* fs.readFileString(file)).replace("hello from the fixture", "hello again"),
      );
      proxy.state.changeVariableBeforeCommit = true;
      const failed = yield* stack
        .deploy(app("race", backend, { rootDir, env: { MODE: "two" }, url: proxy.url }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "ConcurrentPush" });
      expect(yield* hello(backend)).toBe("hello from the fixture");
      expect((yield* variables(backend)).MODE).toBe("theirs");
      yield* stack.destroy();
    }),
  options,
);

const schemaOf = (table: string) => `import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({ messages: ${table} });
`;

const MESSAGES = `defineTable({ body: v.string(), tag: v.optional(v.string()) })`;

test.provider(
  "another push replaces a pending schema before validation finishes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* startBackend(stack, "schema-race", backend);
      const rootDir = yield* scratchApp("selfhosted-schema-race");
      const other = yield* scratchApp("selfhosted-schema-other");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(path.join(other, "convex/schema.ts"), schemaOf(MESSAGES));
      const request = yield* buildPushRequest({ appDir: other });
      const competing = Push.startPush({ ...request, adminKey: backend.adminKey }).pipe(
        Effect.provide(fromDeployment({ url: backend.url })),
        Effect.provide(FetchHttpClient.layer),
      );
      const proxy = yield* lossyProxy(backend, () => Effect.runPromise(competing));
      const failed = yield* stack
        .deploy(app("schema-race", backend, { rootDir, url: proxy.url, env: { MODE: "two" } }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "ConcurrentPush" });
      expect((yield* variables(backend)).MODE).toBe("two");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "the checks before a push find a dropped and an added index of a table with documents",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-indexes");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const schema = path.join(rootDir, "convex/schema.ts");
      yield* fs.writeFileString(schema, schemaOf(`${MESSAGES}.index("by_body", ["body"])`));
      yield* startBackend(stack, "indexes", backend);
      yield* stack.deploy(app("indexes", backend, { rootDir }));
      yield* Effect.tryPromise(() =>
        new ConvexHttpClient(backend.url).mutation(anyApi.messages!.add!, { body: "kept" }),
      );

      yield* fs.writeFileString(schema, schemaOf(`${MESSAGES}.index("by_tag", ["tag"])`));
      const request = yield* buildPushRequest({ appDir: rootDir });
      const evaluation = yield* Push.evaluateSchema({
        ...request,
        adminKey: backend.adminKey,
      }).pipe(Effect.provide(fromDeployment({ url: backend.url })));
      // The table has one document, so the size of a large table is 1 here.
      expect(droppedIndexes(evaluation, 1)).toEqual([
        { componentPath: "", name: "messages.by_body", documents: 1 },
      ]);
      expect(blockingIndexes(evaluation, 1)).toEqual([
        { componentPath: "", name: "messages.by_tag", documents: 1 },
      ]);
      expect(droppedIndexes(evaluation, 2)).toEqual([]);
      expect(blockingIndexes(evaluation, 2)).toEqual([]);
      // With the real size, the deploy runs the same checks and pushes.
      yield* stack.deploy(app("indexes", backend, { rootDir }));
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a failed schema evaluation stops the push and restores variables unless both checks are disabled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-evaluation");
      const proxy = yield* lossyProxy(backend);
      const deploy = (mode: string, skipLargeIndexesCheck = false, allowUnstagingSchema = false) =>
        stack.deploy(
          app("evaluation", backend, {
            rootDir,
            env: { MODE: mode },
            url: proxy.url,
            skipLargeIndexesCheck,
            allowUnstagingSchema,
          }),
        );
      yield* startBackend(stack, "evaluation", backend);
      yield* deploy("one");
      delete proxy.state.startBody;
      proxy.state.refuseSchemaEvaluation = true;
      for (const [skip, allow] of [
        [false, false],
        [true, false],
        [false, true],
      ] as const) {
        const failed = yield* deploy("two", skip, allow).pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "CodePushFailed", step: "evaluateSchema" });
        expect(proxy.state.startBody).toBeUndefined();
        expect((yield* variables(backend)).MODE).toBe("one");
      }
      yield* deploy("two", true, true);
      expect(proxy.state.startBody).toBeDefined();
      expect((yield* variables(backend)).MODE).toBe("two");
      yield* stack.destroy();
    }),
  options,
);

const SEED = `import { mutationGeneric } from "convex/server";
import { v } from "convex/values";

export const many = mutationGeneric({
  args: { count: v.number() },
  handler: async (ctx, { count }) => {
    for (let i = 0; i < count; i++) await ctx.db.insert("messages", { body: "seed" });
  },
});
`;

test.provider(
  "a push that adds or drops an index of a table with 100,000 documents stops, as `convex deploy` does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-large-index");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const schema = path.join(rootDir, "convex/schema.ts");
      yield* fs.writeFileString(schema, schemaOf(`${MESSAGES}.index("by_body", ["body"])`));
      yield* fs.writeFileString(path.join(rootDir, "convex/seed.ts"), SEED);
      yield* startBackend(stack, "large-index", backend);
      yield* stack.deploy(app("large-index", backend, { rootDir }));
      const client = new ConvexHttpClient(backend.url);
      // The backend limits the bytes written per second, so a batch waits and tries again.
      for (let batch = 0; batch < 50; batch++) {
        yield* Effect.tryPromise(() => client.mutation(anyApi.seed!.many!, { count: 2000 })).pipe(
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 120 }),
        );
      }

      // The real CLI, with no terminal, on the same backend and the same files.
      const home = yield* fs.makeTempDirectoryScoped();
      const cliDeploy = convexCli(
        ["deploy"],
        {
          CI: "1",
          HOME: home,
          CONVEX_SELF_HOSTED_URL: backend.url,
          CONVEX_SELF_HOSTED_ADMIN_KEY: Redacted.value(backend.adminKey),
        },
        rootDir,
      );
      const deploy = stack.deploy(app("large-index", backend, { rootDir })).pipe(Effect.flip);

      yield* fs.writeFileString(
        schema,
        schemaOf(`${MESSAGES}.index("by_body", ["body"]).index("by_tag", ["tag"])`),
      );
      const cliAdds = yield* cliDeploy;
      expect(cliAdds.code).toBe(1);
      expect(cliAdds.output).toContain("backfilling");
      expect(cliAdds.output).toContain("--skip-large-indexes-check");
      expect(yield* deploy).toMatchObject({
        _tag: "LargeIndexBackfill",
        indexes: [{ componentPath: "", name: "messages.by_tag", documents: 100_000 }],
      });

      yield* fs.writeFileString(schema, schemaOf(MESSAGES));
      const cliDrops = yield* cliDeploy;
      expect(cliDrops.code).toBe(1);
      expect(cliDrops.output).toContain("be backfilled again");
      expect(cliDrops.output).toContain("--skip-large-indexes-check");
      expect(yield* deploy).toMatchObject({
        _tag: "LargeIndexDeletion",
        indexes: [{ componentPath: "", name: "messages.by_body", documents: 100_000 }],
      });

      yield* stack.deploy(app("large-index", backend, { rootDir, skipLargeIndexesCheck: true }));
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a push that discards a staged validator fails before the push, and passes when allowed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-staged");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const schema = path.join(rootDir, "convex/schema.ts");
      yield* fs.writeFileString(schema, schemaOf(`${MESSAGES}.staged({ tag: v.string() })`));
      yield* startBackend(stack, "staged", backend);
      yield* stack.deploy(app("staged", backend, { rootDir, env: { MODE: "one" } }));

      yield* fs.writeFileString(schema, schemaOf(MESSAGES));
      const failed = yield* stack
        .deploy(app("staged", backend, { rootDir, env: { MODE: "two" } }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({
        _tag: "StagedValidatorDeletion",
        tables: [{ componentPath: "", tableName: "messages" }],
      });
      expect((yield* variables(backend)).MODE).toBe("one");

      yield* stack.deploy(
        app("staged", backend, { rootDir, env: { MODE: "two" }, allowUnstagingSchema: true }),
      );
      expect((yield* variables(backend)).MODE).toBe("two");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a push exposes the same entry points and component behavior as `convex deploy`",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const viaCli = yield* makeBackend;
      const viaResource = yield* makeBackend;
      // The same app in two folders: the CLI writes generated code into its folder.
      const cliDir = yield* scratchApp("selfhosted-parity-cli", PUSH_REQUEST_FIXTURE_DIR);
      const rootDir = yield* scratchApp("selfhosted-parity", PUSH_REQUEST_FIXTURE_DIR);
      yield* addExternalPackage(cliDir);
      yield* addExternalPackage(rootDir);
      const proxy = yield* lossyProxy(viaResource);
      const both = (push: boolean) =>
        Effect.gen(function* () {
          yield* Docker.Container("BackendA", {
            image: BACKEND_IMAGE,
            environment: { INSTANCE_NAME, INSTANCE_SECRET },
            ports: [{ external: viaCli.port, internal: 3210 }],
            start: true,
          });
          const container = yield* Docker.Container("BackendB", {
            image: BACKEND_IMAGE,
            environment: { INSTANCE_NAME, INSTANCE_SECRET },
            ports: [{ external: viaResource.port, internal: 3210 }],
            start: true,
          });
          if (!push) return;
          yield* Convex.Functions("Functions", {
            backend: {
              url: Output.map(container.id, () => proxy.url),
              adminKey: viaResource.adminKey,
            },
            rootDir,
          });
        });
      yield* stack.deploy(both(false));
      yield* ready(viaCli);
      yield* ready(viaResource);

      const cli = yield* convexCli(
        ["deploy"],
        {
          // No Sentry client and no Convex login of this machine.
          CI: "1",
          HOME: yield* fs.makeTempDirectoryScoped(),
          CONVEX_SELF_HOSTED_URL: viaCli.url,
          CONVEX_SELF_HOSTED_ADMIN_KEY: Redacted.value(viaCli.adminKey),
        },
        cliDir,
      );
      expect(`${cli.code}\n${cli.output}`).toMatch(/^0\n/);
      yield* stack.deploy(both(true));
      if (!proxy.state.startBody) throw new Error("The proxy received no startPush request.");
      const { adminKey, ...sent } = JSON.parse(proxy.state.startBody);
      expect(adminKey === Redacted.value(viaResource.adminKey)).toBe(true);
      const built = yield* buildPushRequest({ appDir: rootDir });
      // Only JSON key order may change when the SDK encodes the request.
      expect(sent).toEqual(JSON.parse(JSON.stringify(built)));

      // Compare the live interfaces across two directories. pushRequest.test.ts
      // checks all the bytes with the same input paths.
      const deployed = (backend: Backend) =>
        Push.getConfigHashes({ adminKey: backend.adminKey }).pipe(
          Effect.provide(fromDeployment({ url: backend.url })),
          Effect.map((answer) => ({
            ...answer,
            moduleHashes: answer.moduleHashes
              .filter((m) => !m.path.startsWith("_deps/"))
              .map(({ path, environment }) => ({ path, environment }))
              .sort((a, b) => a.path.localeCompare(b.path)),
          })),
        );
      const fromCli = yield* deployed(viaCli);
      expect(fromCli.moduleHashes.map((module) => module.path)).toContain("nodeTools.js");
      expect(yield* deployed(viaResource)).toEqual(fromCli);

      // The hashes cover only the app's modules, so one call goes through the components.
      const measured = (backend: Backend) =>
        Effect.tryPromise(() =>
          new ConvexHttpClient(backend.url).mutation(anyApi.notes!.measured!, { name: "four" }),
        );
      expect(yield* measured(viaCli)).toBe(4);
      expect(yield* measured(viaResource)).toBe(4);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a variable set by hand is not overwritten without adopt (self-hosted)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-foreign");
      yield* startBackend(stack, "foreign", backend);
      yield* stack.deploy(app("foreign", backend, { rootDir }));
      yield* deployments
        .updateEnvironmentVariables({ changes: [{ name: "HAND", value: "theirs" }] })
        .pipe(Effect.provide(fromDeployment({ url: backend.url, token: backend.adminKey })));

      const refused = yield* stack
        .deploy(app("foreign", backend, { rootDir, env: { HAND: "ours" } }))
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "VariablesOwnedBySomeoneElse", names: ["HAND"] });
      expect((yield* variables(backend)).HAND).toBe("theirs");

      yield* stack.deploy(
        app("foreign", backend, { rootDir, env: { HAND: "ours" }, adopting: true }),
      );
      expect((yield* variables(backend)).HAND).toBe("ours");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a .env.local selecting another backend does not redirect the push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-env-local");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(rootDir, ".env.local"),
        "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:9\nCONVEX_SELF_HOSTED_ADMIN_KEY=wrong|00\n",
      );
      yield* startBackend(stack, "env-local", backend);
      yield* stack.deploy(app("env-local", backend, { rootDir }));
      expect(yield* hello(backend)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "an unchanged app plans no push (self-hosted)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-memo");
      yield* startBackend(stack, "memo", backend);
      yield* stack.deploy(app("memo", backend, { rootDir, env: { MODE: "one" } }));
      const plan = yield* stack.plan(app("memo", backend, { rootDir, env: { MODE: "one" } }));
      const action = Object.values(plan.resources).find(
        (entry) => entry.resource.Type === "Convex.Functions",
      )?.action;
      expect(action).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a folder tracks its configured functions and their imports outside rootDir",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const backend = yield* makeBackend;
      const project = yield* scratchApp("selfhosted-sibling");
      const rootDir = path.join(project, "frontend");
      yield* fs.makeDirectory(rootDir);
      yield* fs.copyFile(path.join(project, "package.json"), path.join(rootDir, "package.json"));
      yield* fs.writeFileString(path.join(rootDir, "convex.json"), '{"functions":"../convex/"}');
      yield* startBackend(stack, "sibling", backend);
      const deploy = app("sibling", backend, { rootDir });
      yield* stack.deploy(deploy);
      expect(yield* hello(backend)).toBe("hello from the fixture");

      const shared = path.join(project, "shared.ts");
      yield* fs.writeFileString(shared, 'export const message = "one";');
      yield* fs.writeFileString(
        path.join(project, "convex/hello.ts"),
        `import { queryGeneric } from "convex/server";
import { message } from "../shared";
export const get = queryGeneric({ args: {}, handler: () => message });`,
      );
      yield* stack.deploy(deploy);
      expect(yield* hello(backend)).toBe("one");
      yield* fs.writeFileString(shared, 'export const message = "two";');
      yield* stack.deploy(deploy);
      expect(yield* hello(backend)).toBe("two");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "switching to another backend leaves its variables alone and cleans up the old one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const first = yield* makeBackend;
      const second = yield* makeBackend;
      const rootDir = yield* scratchApp("selfhosted-switch");
      const both = (target: Backend, env?: Record<string, string>, adopting?: boolean) =>
        Effect.gen(function* () {
          const a = yield* Docker.Container("BackendA", {
            image: BACKEND_IMAGE,
            environment: { INSTANCE_NAME, INSTANCE_SECRET },
            ports: [{ external: first.port, internal: 3210 }],
            start: true,
          });
          const b = yield* Docker.Container("BackendB", {
            image: BACKEND_IMAGE,
            environment: { INSTANCE_NAME, INSTANCE_SECRET },
            ports: [{ external: second.port, internal: 3210 }],
            start: true,
          });
          if (env === undefined) return;
          const container = target === first ? a : b;
          yield* Convex.Functions("Functions", {
            backend: {
              url: Output.map(container.id, () => target.url),
              adminKey: target.adminKey,
            },
            rootDir,
            env,
          }).pipe(adopt(adopting ?? false));
        });
      yield* stack.deploy(both(first));
      for (const backend of [first, second]) {
        const client = yield* HttpClient.HttpClient;
        yield* HttpClient.filterStatusOk(client)
          .get(`${backend.url}/version`)
          .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
      }
      yield* stack.deploy(both(first, { SHARED: "mine", ONLY_A: "a" }));
      yield* deployments
        .updateEnvironmentVariables({ changes: [{ name: "SHARED", value: "theirs" }] })
        .pipe(Effect.provide(fromDeployment({ url: second.url, token: second.adminKey })));

      // SHARED on the second backend belongs to someone else.
      const refused = yield* stack.deploy(both(second, { SHARED: "mine" })).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "VariablesOwnedBySomeoneElse", names: ["SHARED"] });
      expect((yield* variables(second)).SHARED).toBe("theirs");

      yield* stack.deploy(both(second, { SHARED: "mine" }, true));
      expect((yield* variables(second)).SHARED).toBe("mine");
      // The first backend no longer has anything this resource set.
      const left = yield* variables(first);
      expect(left).not.toHaveProperty("SHARED");
      expect(left).not.toHaveProperty("ONLY_A");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a variable edit immediately before startPush prevents a false success",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("review-before-start");
      yield* startBackend(stack, "review-start", backend);
      const proxy = yield* lossyProxy(backend);
      const program = (MODE: string) =>
        app("review-start", backend, { rootDir, url: proxy.url, env: { MODE } });
      yield* stack.deploy(program("one"));
      proxy.state.changeVariableBeforeStart = true;
      const failed = yield* stack.deploy(program("two")).pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "ConcurrentPush" });
      expect((yield* variables(backend)).MODE).toBe("theirs");
      expect((yield* stack.plan(program("two"))).resources.Functions?.action).toBe("update");
      yield* stack.destroy();
    }),
  options,
);

// Older versions stored only the origin, with the path and revision in props.
const useLegacyState = Effect.fn(function* (stack: Test.ScratchStack, origin: string) {
  const state = yield* yield* State;
  const key = { stack: stack.name, stage: stack.stage, fqn: "Functions" };
  const row = yield* state.get(key);
  if (row?.status !== "created") return yield* Effect.die("Missing Functions state");
  const { envNames, hash, salt } = row.attr;
  yield* state.set({ ...key, value: { ...row, attr: { url: origin, envNames, hash, salt } } });
});

for (const change of ["path", "dataRevision", "dataRevision after upgrade"] as const) {
  test.provider(
    `a different backend selected by ${change} has its own variable ownership`,
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const a = yield* makeBackend;
        const b = yield* makeBackend;
        const rootDir = yield* scratchApp("review-ownership-" + change);
        const containers = Effect.gen(function* () {
          yield* app("review-first-" + change, a);
          yield* app("review-second-" + change, b);
        });
        yield* stack.deploy(containers);
        yield* ready(a);
        yield* ready(b);
        // Both local instances accept the fixture key. The proxy selects the live instance.
        const proxy = yield* lossyProxy(a);
        const program = (revision: string, url = proxy.url, reverted = false) =>
          Effect.gen(function* () {
            yield* containers;
            yield* Convex.Functions("Functions", {
              rootDir,
              backend: {
                url: change === "path" ? proxy.url + "/instance-" + revision : url,
                dataRevision: change === "path" ? undefined : revision,
                adminKey: a.adminKey,
              },
              env: reverted
                ? { MODE: "mine", EDIT: "changed" }
                : { MODE: "mine", EDIT: "old", SHARED: "same" },
            }).pipe(adopt(false));
          });
        yield* stack.deploy(program("1"));
        if (change === "dataRevision after upgrade") yield* useLegacyState(stack, proxy.url);
        yield* deployments
          .updateEnvironmentVariables({
            changes: [
              { name: "MODE", value: "theirs" },
              { name: "SHARED", value: "same" },
            ],
          })
          .pipe(Effect.provide(fromDeployment({ url: b.url, token: b.adminKey })));
        proxy.state.nextBackend = b;
        for (let attempt = 0; attempt < 2; attempt++) {
          const failed = yield* stack.deploy(program("2")).pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "VariablesOwnedBySomeoneElse", names: ["MODE"] });
        }
        if (change === "path") {
          // Return to A. Cleanup of its old generation must drop only SHARED.
          const reverted = program("1", proxy.url, true);
          yield* stack.deploy(reverted);
          const live = yield* variables(a);
          expect(live.MODE).toBe("mine");
          expect(live.EDIT).toBe("changed");
          expect(live.SHARED).toBeUndefined();
          expect((yield* stack.plan(reverted)).resources.Functions?.action).toBe("noop");
        } else {
          // The replacement database at the same address owns SHARED, even
          // though its value matches A. A later switch must leave it alone.
          yield* stack.deploy(program("3", a.url));
        }
        yield* stack.deploy(containers);
        if (change === "path") expect((yield* variables(a)).MODE).toBeUndefined();
        expect(yield* variables(b)).toMatchObject({ MODE: "theirs", SHARED: "same" });
        yield* stack.destroy();
      }),
    options,
  );
}

test.provider(
  "an Effect can supply the whole backend for a direct declaration",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* startBackend(stack, "effect-target", backend);
      const program = Effect.gen(function* () {
        yield* app("effect-target", backend);
        yield* Convex.Functions("Functions", {
          backend: Effect.succeed({ url: backend.url, adminKey: backend.adminKey }),
          auth: { providers: [] },
        });
      });
      yield* stack.deploy(program);
      expect((yield* variables(backend)).ALCHEMY_STACK_NAME).toBe(stack.name);
      expect((yield* stack.plan(program)).resources.Functions?.action).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "the first upgraded deploy records ownership even when the app is unchanged",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("legacy-delete");
      yield* startBackend(stack, "legacy", backend);
      const containers = app("legacy", backend);
      const proxy = yield* lossyProxy(backend);
      const program = Effect.gen(function* () {
        yield* containers;
        yield* Convex.Functions("Functions", {
          rootDir: Effect.succeed(rootDir),
          backend: {
            url: proxy.url + "/instance-1",
            adminKey: backend.adminKey,
            dataRevision: "first",
          },
          env: { MODE: "mine" },
        });
      });
      yield* stack.deploy(program);
      expect((yield* variables(backend)).MODE).toBe("mine");
      yield* useLegacyState(stack, proxy.url);
      yield* stack.deploy(program);
      yield* stack.deploy(containers);
      expect((yield* variables(backend)).MODE).toBeUndefined();
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "an ambiguous env write before any push restores the previous value when it still matches",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("review-env-write");
      yield* startBackend(stack, "review-write", backend);
      const proxy = yield* lossyProxy(backend);
      const program = (MODE: string) =>
        app("review-write", backend, { rootDir, url: proxy.url, env: { MODE } });
      yield* stack.deploy(program("one"));
      proxy.state.startBody = undefined;
      proxy.state.loseWriteReply = true;
      const failure = yield* stack.deploy(program("two")).pipe(Effect.flip);
      const mode = (yield* variables(backend)).MODE;
      yield* stack.destroy();
      expect(failure._tag).toBe("BadGateway");
      expect(proxy.state.startBody).toBeUndefined();
      expect(mode).toBe("one");
    }),
  options,
);

test.provider(
  "a null schema poll response fails with CodePushFailed and restores variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("review-wait");
      yield* startBackend(stack, "review-wait", backend);
      const proxy = yield* lossyProxy(backend);
      const program = (MODE: string) =>
        app("review-wait", backend, { rootDir, url: proxy.url, env: { MODE } });
      yield* stack.deploy(program("one"));
      proxy.state.nullWait = true;
      const failure = yield* stack.deploy(program("two")).pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "CodePushFailed", step: "waitForSchema" });
      expect((yield* variables(backend)).MODE).toBe("one");
      yield* stack.destroy();
    }),
  options,
);

interface Issuer extends Resource<"Test.Issuer", {}, { domain: string }, { backendUrl: string }> {}
const Issuer = Resource<Issuer>("Test.Issuer");

const cyclic = Test.make({
  providers: Layer.mergeAll(
    Convex.providers(),
    Docker.providers(),
    Provider.succeed(Issuer, {
      list: () => Effect.succeed([]),
      diff: () => Effect.void,
      precreate: () => Effect.succeed({ domain: "https://placeholder.example.org" }),
      reconcile: () => Effect.succeed({ domain: "https://actual.example.org" }),
      delete: () => Effect.void,
    }),
  ),
});

cyclic.test.provider(
  "a cyclic dependency pushes the resolved auth issuer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* startBackend(stack, "auth-cycle", backend);
      const proxy = yield* lossyProxy(backend);
      const program = Effect.gen(function* () {
        yield* app("auth-cycle", backend);
        const issuer = yield* Issuer("Issuer", {});
        const functions = yield* Convex.Functions("Functions", {
          backend: { url: proxy.url, adminKey: backend.adminKey },
          auth: { providers: [{ domain: issuer.domain, applicationID: "convex" }] },
        });
        yield* issuer.bind("backend", { backendUrl: functions.url });
      });
      yield* stack.deploy(program);
      const lastPush = proxy.state.startBody;
      expect(lastPush?.includes("https://actual.example.org")).toBe(true);
      expect(lastPush?.includes("https://placeholder.example.org")).toBe(false);
      expect((yield* stack.plan(program)).resources.Functions?.action).toBe("noop");
      yield* stack.deploy(app("auth-cycle", backend));
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a post-commit edit must not orphan a new variable",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("postcommit-edit");
      yield* startBackend(stack, "postcommit", backend);
      const proxy = yield* lossyProxy(backend);
      const program = (env: Record<string, string>) =>
        app("postcommit", backend, { rootDir, env, url: proxy.url });
      yield* stack.deploy(program({ MODE: "old", UNTOUCHED: "old" }));
      proxy.state.changeVariableAfterCommit = true;
      const update = program({ ADDED: "new" });
      yield* stack.deploy(update);
      proxy.state.changeVariableAfterCommit = false;
      const live = yield* variables(backend);
      expect(live).toMatchObject({ MODE: "theirs", ADDED: "new" });
      expect(live).not.toHaveProperty("UNTOUCHED");
      expect((yield* stack.plan(update)).resources.Functions?.action).toBe("noop");
      yield* stack.deploy(update);
      // Remove Functions while the backend remains reachable.
      yield* stack.deploy(app("postcommit", backend));
      const remaining = yield* variables(backend);
      expect(remaining.MODE).toBe("theirs");
      expect(remaining).not.toHaveProperty("ADDED");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a rotated backend key is persisted for later cleanup",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("rotated-key");
      yield* startBackend(stack, "rotated", backend);
      const program = (key: Backend["adminKey"]) =>
        app("rotated", { ...backend, adminKey: key }, { rootDir, env: { MODE: "one" } });
      yield* stack.deploy(program(backend.adminKey));
      const rotated = yield* mintAdminKey({
        instanceName: INSTANCE_NAME,
        instanceSecret: INSTANCE_SECRET,
      });
      yield* stack.deploy(program(rotated));
      expect((yield* stack.plan(program(rotated))).resources.Functions?.action).toBe("noop");
      const state = yield* yield* State;
      const row = yield* state.get({ stack: stack.name, stage: stack.stage, fqn: "Functions" });
      if (row?.status !== "created" && row?.status !== "updated")
        return yield* Effect.die("Missing Functions state");
      expect(Redacted.value(row.props.backend.adminKey) === Redacted.value(rotated)).toBe(true);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a hoisted Convex installation cannot turn a sibling package into an empty app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("invalid-project-root");
      yield* startBackend(stack, "project-root", backend);
      yield* stack.deploy(app("project-root", backend, { rootDir }));
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const other = path.join(rootDir, "other");
      yield* fs.makeDirectory(path.join(other, "convex"), { recursive: true });
      yield* fs.writeFileString(path.join(other, "package.json"), '{"private":true}');
      yield* fs.writeFileString(path.join(other, "convex/README.md"), "Unused");
      const failure = yield* stack
        .deploy(app("project-root", backend, { rootDir: other }))
        .pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "InvalidConvexProject" });
      expect(yield* hello(backend)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "destroy after a failed first upgrade preserves variables it cannot verify",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("legacy-update");
      yield* startBackend(stack, "legacy", backend);
      const program = (env: Record<string, string>) => app("legacy", backend, { rootDir, env });
      yield* stack.deploy(program({ MODE: "x", DROPPED: "old", EDITED: "original" }));
      yield* useLegacyState(stack, backend.url);
      yield* breakApp(rootDir);
      const failed = yield* stack
        .deploy(program({ TOKEN: "test", EDITED: "theirs", MODE: "y" }))
        .pipe(Effect.flip);
      const restored = yield* variables(backend);
      yield* deployments
        .updateEnvironmentVariables({ changes: [{ name: "EDITED", value: "theirs" }] })
        .pipe(Effect.provide(fromDeployment({ url: backend.url, token: backend.adminKey })));
      yield* stack.deploy(app("legacy", backend));
      const removed = yield* variables(backend);
      expect(failed).toMatchObject({ _tag: "CodePushFailed" });
      expect(restored).toMatchObject({ MODE: "x", DROPPED: "old", EDITED: "original" });
      expect(removed).toMatchObject({ MODE: "x", DROPPED: "old", EDITED: "theirs" });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "renamedFrom and retain preserve live variables across a rename and a proxy URL change",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      const rootDir = yield* scratchApp("rename-proxy");
      const proxy = yield* lossyProxy(backend);
      yield* startBackend(stack, "rename", backend);
      const program = (id: string, prefix: string, retain = false) =>
        Effect.gen(function* () {
          yield* app("rename", backend);
          const functions = Convex.Functions(id, {
            rootDir,
            backend: { url: proxy.url + prefix, adminKey: backend.adminKey },
            env: { MODE: "one" },
          });
          yield* (id === "Renamed" ? functions.pipe(renamedFrom("Original")) : functions).pipe(
            RemovalPolicy.retain(retain),
          );
        });
      yield* stack.deploy(program("Original", "/instance-1"));
      yield* stack.deploy(program("Renamed", "/instance-1"));
      expect((yield* variables(backend)).MODE).toBe("one");
      yield* stack.deploy(program("Renamed", "/instance-2", true));
      expect((yield* variables(backend)).MODE).toBe("one");
      yield* stack.deploy(program("Renamed", "/instance-2"));
      yield* stack.deploy(app("rename", backend));
      expect((yield* variables(backend)).MODE).toBeUndefined();
      yield* stack.destroy();
    }),
  options,
);
