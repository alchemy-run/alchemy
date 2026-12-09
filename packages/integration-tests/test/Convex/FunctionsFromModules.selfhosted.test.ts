// Exploration: `Convex.Functions` deploys an app whose modules are classes:
// `Convex.Module`, one of the default runtime and one of Node.js, and the
// schema, crons and HTTP classes, to a self-hosted backend in Docker.
import * as Convex from "@alchemy.run/convex";
import { mintAdminKey } from "@alchemy.run/convex/internal/adminKey";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { DigestModule } from "./fixtures/effect-modules/src/digest.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { CronsUnknownFunction } from "./fixtures/effect-modules/src/invalid-special.ts";
import { ImplementsAnotherModule } from "./fixtures/effect-modules/src/invalid.ts";
import { MessagesModule } from "./fixtures/effect-modules/src/messages.live.ts";
import { AppSchema } from "./fixtures/effect-modules/src/messages.ts";
import { StatsModule } from "./fixtures/effect-modules/src/stats.ts";
import { BarrelModule } from "./fixtures/effect-modules/src/variants/barrel.ts";
import { AnnotatedModule } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";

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

/** The schema, a default-runtime module, a Node.js module, and a module in a folder. */
const MODULES = [AppSchema, MessagesModule, DigestModule, StatsModule];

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

type Push = Pick<Convex.FunctionsDeclaration, "modules" | "via">;

const app = (suffix: string, backend: Backend, push?: Push) =>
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
        ...push,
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
      yield* stack.deploy(app("both", backend, { modules: MODULES }));
      const rolldown = yield* exercise(backend, "rolldown");
      yield* stack.deploy(app("both", backend, { modules: MODULES, via: "folder" }));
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
        app("root", backend, { modules: [...MODULES, BarrelModule, AnnotatedModule] }),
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

const listed = (backend: Backend, channel: string) =>
  Effect.tryPromise((): Promise<ReadonlyArray<{ readonly body: string }>> =>
    new ConvexHttpClient(backend.url).query(anyApi.messages!.list!, { channel }),
  );

const WAYS: ReadonlyArray<"rolldown" | "folder"> = ["rolldown", "folder"];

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
          app(`special-${via}`, backend, { modules: [...MODULES, AppCrons, AppHttp], via }),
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
        const answer: unknown = yield* Effect.tryPromise(async () => {
          const response = await fetch(`${backend.url}/api/query`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Convex ${Redacted.value(backend.adminKey)}`,
            },
            body: JSON.stringify({
              path: "_system/frontend/listCronJobs",
              args: {},
              format: "json",
            }),
          });
          return await response.json();
        });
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

test.provider(
  "a cron job for a function that no module serves stops the deploy and names the job and the function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const exit = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid-cron", {
            backend: { url: "http://127.0.0.1:9", adminKey: Redacted.make("not-a-key") },
            modules: [...MODULES, CronsUnknownFunction],
          }),
        )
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
  "a Layer that implements a function of another module stops the deploy and names the function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The Layer is built at deploy, so the fault is found before any push.
      const exit = yield* stack
        .deploy(
          Convex.Functions("Functions-invalid", {
            backend: { url: "http://127.0.0.1:9", adminKey: Redacted.make("not-a-key") },
            modules: [ImplementsAnotherModule],
          }),
        )
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const message = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
      expect(message).toContain("InvalidConvexProject");
      expect(message).toContain(
        'The Layer of the module "messages" implements "stats:count", which the module does not list.',
      );
      yield* stack.destroy();
    }),
  options,
);
