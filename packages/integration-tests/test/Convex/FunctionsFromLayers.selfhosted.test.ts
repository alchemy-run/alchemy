// Exploration: `Convex.Functions` deploys an app that has no `convex/` folder,
// only an entry module with declarations and a Layer, to a self-hosted
// backend in Docker. Each case is one way to make the push request.
import * as Convex from "@alchemy.run/convex";
import { mintAdminKey } from "@alchemy.run/convex/internal/adminKey";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";
import { files as catalogFiles } from "./fixtures/command-catalog/src/files.ts";
import { Messages } from "./fixtures/effect/src/messages.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

const options = {
  tags: ["local", "provider:convex", "provider:convex:functions"],
  timeout: 300_000,
};

const INSTANCE_NAME = "alchemy-push-test";
/** A fixed test secret: 32 bytes, hex. */
const INSTANCE_SECRET = Redacted.make(
  "4361726c4d6172784361726c4d6172784361726c4d6172784361726c4d617278",
);

const LAYERS_DIR = `${import.meta.dirname}/fixtures/effect-layers`;
/**
 * The entry module: the `effect` fixture's declarations and one more module,
 * `stats/channels`, with their Layer as the default export. Two modules make
 * the bundler split shared code into `_deps/` chunks.
 */
const MAIN = `${LAYERS_DIR}/src/app-with-stats.ts`;
/** The same app as one default export: `{ functions, tables, layer }`. */
const CATALOG_MAIN = `${LAYERS_DIR}/src/catalog.ts`;
const CATALOG_DIR = `${import.meta.dirname}/fixtures/command-catalog`;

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

type Way = Pick<Convex.FunctionsDeclaration, "via" | "discover" | "tables" | "main">;

const app = (suffix: string, backend: Backend, way?: Way) =>
  Effect.gen(function* () {
    const container = yield* Docker.Container("Backend", {
      name: `alchemy-test-convex-push-layers-${suffix}`,
      image: BACKEND_IMAGE,
      environment: { INSTANCE_NAME, INSTANCE_SECRET },
      ports: [{ external: backend.port, internal: 3210 }],
      start: true,
    });
    if (way !== undefined) {
      // One id for each case: the generated folder has the id in its name.
      yield* Convex.Functions(`Functions-${suffix}`, {
        backend: { url: Output.map(container.id, () => backend.url), adminKey: backend.adminKey },
        main: MAIN,
        env: { MESSAGE_PREFIX: "> " },
        ...way,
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

interface Row {
  readonly _id: string;
  readonly body: string;
  readonly delivered?: boolean;
}

/** The mutation, the mutation it schedules, the query, and the action that runs both. */
const exercise = (backend: Backend) =>
  Effect.gen(function* () {
    const client = new ConvexHttpClient(backend.url);
    const list = (channel: string) =>
      Effect.tryPromise((): Promise<ReadonlyArray<Row>> =>
        client.query(anyApi.messages!.list!, { channel }),
      );
    const id: string = yield* Effect.tryPromise(() =>
      client.mutation(anyApi.messages!.add!, { channel: "general", body: "hello" }),
    );
    // The constructor read MESSAGE_PREFIX from the deployment's variables.
    expect(yield* list("general")).toMatchObject([
      { _id: id, channel: "general", body: "> hello" },
    ]);
    // `add` scheduled the internal `markDelivered`, which runs after the insert commits.
    const delivered = yield* list("general").pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (rows) => rows[0]?.delivered === true,
        times: 40,
      }),
    );
    expect(delivered[0]?.delivered).toBe(true);
    const count: number = yield* Effect.tryPromise(() =>
      client.action(anyApi.messages!.summarize!, { channel: "general" }),
    );
    expect(count).toBe(1);
    expect((yield* list("general")).map((row) => row.body)).toContain("> 1 messages");
    // The second module, in a folder.
    const total: number = yield* Effect.tryPromise(() =>
      client.query(anyApi.stats!.channels!.count!, { channel: "general" }),
    );
    expect(total).toBe(2);
    // A typed failure reaches the caller as a ConvexError with the encoded value.
    const failure = yield* Effect.tryPromise(() =>
      client.mutation(anyApi.messages!.add!, { channel: "", body: "x" }),
    ).pipe(Effect.flip);
    expect(String(failure.cause)).toContain("EmptyChannel");
  });

const WAYS: ReadonlyArray<readonly [name: string, way: Way]> = [
  ["a-exports", { via: "folder", discover: "exports" }],
  ["a-registry", { via: "folder", discover: "registry", tables: [Messages] }],
  ["c-exports", { via: "rolldown", discover: "exports" }],
  ["c-registry", { via: "rolldown", discover: "registry", tables: [Messages] }],
  // The entry module exports one value: the declarations, the tables and the Layer.
  ["a-catalog", { via: "folder", discover: "catalog", main: CATALOG_MAIN }],
  ["c-catalog", { via: "rolldown", discover: "catalog", main: CATALOG_MAIN }],
];

test.provider(
  "an entry module that also declares infrastructure is refused by the backend (rolldown)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(app("c-stack", backend));
      yield* ready(backend);
      // rolldown bundles it, but the module still imports `node:` modules of
      // the deploy-time code, which the Convex runtime does not have.
      const failed = yield* stack
        .deploy(app("c-stack", backend, { via: "rolldown", main: `${LAYERS_DIR}/src/stack.ts` }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "CodePushFailed" });
      expect(String(failed)).toContain("Unsupported scheme (node) in node:");
      yield* stack.destroy();
    }),
  options,
);

/** A backend, and on it the functions folder that `files` holds as text. */
const catalog = (
  suffix: string,
  backend: Backend,
  push?: { readonly rootDir: string; readonly files: Record<string, string> },
) =>
  Effect.gen(function* () {
    const container = yield* Docker.Container("Backend", {
      name: `alchemy-test-convex-push-layers-${suffix}`,
      image: BACKEND_IMAGE,
      environment: { INSTANCE_NAME, INSTANCE_SECRET },
      ports: [{ external: backend.port, internal: 3210 }],
      start: true,
    });
    if (push !== undefined) {
      yield* Convex.Functions(`Functions-${suffix}`, {
        backend: { url: Output.map(container.id, () => backend.url), adminKey: backend.adminKey },
        // No module of the catalog's Convex host is a file of the app.
        ...push,
        // The app outside the repository is in no git work tree.
        memo: false,
      });
    }
  });

test.provider(
  "the functions of a command catalog, in a component, are pushed from text and answer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeBackend;
      yield* stack.deploy(catalog("catalog", backend));
      yield* ready(backend);
      yield* stack.deploy(
        catalog("catalog", backend, { rootDir: CATALOG_DIR, files: catalogFiles() }),
      );

      const client = new ConvexHttpClient(backend.url);
      const note = { channel: "general", body: "hello" };
      const id: string = yield* Effect.tryPromise(() =>
        client.mutation(anyApi.probe!.notes_add!, { args: note }),
      );
      expect(typeof id).toBe("string");
      const notes: ReadonlyArray<unknown> = yield* Effect.tryPromise(() =>
        client.query(anyApi.probe!.notes_list!, { args: { channel: "general" } }),
      );
      expect(notes).toEqual([note]);
      const count: number = yield* Effect.tryPromise(() =>
        client.query(anyApi.probe!.stats_count!, { args: { channel: "general" } }),
      );
      expect(count).toBe(1);
      // Each command is its own function, so Convex checks its arguments.
      const refused = yield* Effect.tryPromise(() =>
        client.mutation(anyApi.probe!.notes_add!, { args: { channel: 1 } }),
      ).pipe(Effect.flip);
      expect(String(refused.cause)).toContain("ArgumentValidationError");
      yield* stack.destroy();
    }),
  options,
);

/**
 * A folder outside the repository with a catalog app: a `package.json`, and
 * a `files.ts` that exports `files()`. The test runs only when it is set.
 */
const OUTSIDE = process.env.CONVEX_EXPLORE_CATALOG_APP;
if (OUTSIDE !== undefined) {
  test.provider(
    "the functions of a catalog app outside the repository are pushed from text and answer",
    (stack) =>
      Effect.gen(function* () {
        const outside: {
          readonly files: () => Record<string, string>;
          /** Calls of functions in `probe`, and a part of what each returns. */
          readonly checks: ReadonlyArray<{
            readonly kind: "query" | "mutation";
            readonly fn: string;
            readonly args: Record<string, unknown>;
            readonly result: unknown;
          }>;
        } = yield* Effect.promise(() => import(`${OUTSIDE}/files.ts`));
        yield* stack.destroy();
        const backend = yield* makeBackend;
        yield* stack.deploy(catalog("outside", backend));
        yield* ready(backend);
        yield* stack.deploy(
          catalog("outside", backend, { rootDir: OUTSIDE, files: outside.files() }),
        );

        const client = new ConvexHttpClient(backend.url);
        // Commands of the app's catalog, through its component.
        expect(outside.checks.length).toBeGreaterThan(0);
        for (const check of outside.checks) {
          const reference = anyApi.probe![check.fn]!;
          const result: unknown = yield* Effect.tryPromise(() =>
            check.kind === "query"
              ? client.query(reference, check.args)
              : client.mutation(reference, check.args),
          );
          if (typeof check.result === "object" && check.result !== null) {
            expect(result).toMatchObject(check.result);
          } else {
            expect(result).toBe(check.result);
          }
        }
        yield* stack.destroy();
      }),
    options,
  );
}

for (const [name, way] of WAYS) {
  test.provider(
    `functions that exist only as declarations and a Layer are pushed and answer (${name})`,
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const backend = yield* makeBackend;
        yield* stack.deploy(app(name, backend));
        yield* ready(backend);
        yield* stack.deploy(app(name, backend, way));
        yield* exercise(backend);
        if (way.via === "folder") {
          // The folder that was pushed stays on disk, and is a whole Convex app.
          const fs = yield* FileSystem.FileSystem;
          expect(
            (yield* fs.readDirectory(
              `${LAYERS_DIR}/.alchemy/convex/Functions-${name}/app/convex`,
            )).toSorted(),
          ).toEqual(["messages.ts", "schema.ts", "stats"]);
        }
        yield* stack.destroy();
      }),
    options,
  );
}
