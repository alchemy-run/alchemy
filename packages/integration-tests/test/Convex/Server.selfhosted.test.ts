import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex";
import * as ConvexUI from "@alchemy.run/convex/EffectUI";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Query from "effect/ui/Query";
import AppLive, { App } from "./fixtures/runtimes/App.ts";
import AppInNodeLive from "./fixtures/runtimes/AppInNode.ts";
import AlternateLive from "./fixtures/server/Alternate.ts";
import PressLive, { Press } from "./fixtures/server/Backend.ts";
import HttpOnlyLive, { HttpOnly } from "./fixtures/server/HttpOnly.ts";
import LibraryLive, { Library } from "./fixtures/server/Library.ts";
import TablesLive, { TablesOnly } from "./fixtures/server/TablesOnly.ts";
import TallyLive, { Tally } from "./fixtures/server/Tally.ts";
import UnlistedLive, { Backend as Unlisted } from "./fixtures/server/Unlisted.ts";
import { containerFor, makeSiteBackend, options, startBackend } from "./selfhosted.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

test.provider(
  "Convex.Server loads nested components independently and can replace their implementations",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "server", backend);
      const program = (live: typeof PressLive) =>
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-server", backend);
          return yield* Press.deploy({
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
          });
        }).pipe(
          Effect.provide(live),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ PRESS_TITLE: "Morning", VAULT_SUFFIX: "!" }),
          ),
        );
      const deploy = (live: typeof PressLive) => stack.deploy(program(live));
      const plan = yield* stack.plan(program(PressLive));
      expect(plan.resources.Press?.resource.Type).toBe("Convex.Server");
      expect(plan.resources.PressPush?.resource.Type).toBe("Convex.ServerPush");
      const server = yield* deploy(PressLive);
      const api = Convex.api<typeof Press>();
      // The server's own output, set by the push.
      expect(server.url).toBe(backend.url);
      expect(server.siteUrl).toBeUndefined();
      const client = new ConvexHttpClient(server.url);
      const accepted = yield* Effect.tryPromise(() =>
        client.mutation(api.press.submit, { headline: "From one file" }),
      );
      const read = yield* Effect.tryPromise(() => client.query(api.press.read, {}));
      const printed = yield* Effect.tryPromise(() => client.action(api.print.edition, {}));
      expect(accepted).toBe(true);
      expect(read).toEqual({ title: "Morning", headlines: ["From one file!"] });
      expect(printed).toBe(createHash("sha256").update("Morning\nFrom one file!").digest("hex"));
      // Keep the same app and data. The Layer selected by the stack changes
      // only the archive's implementation, including the runtime entry point.
      yield* deploy(AlternateLive);
      yield* Effect.tryPromise(() => client.mutation(api.press.submit, { headline: "Second" }));
      const updated = yield* Effect.tryPromise(() => client.query(api.press.read, {}));
      expect(updated.headlines).toEqual(["From one file!", "Alternate: Second"]);
      const post = (headline: string) =>
        fetch(backend.siteUrl + "/headlines", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ headline }),
        });
      yield* Effect.tryPromise(async () => {
        expect(await (await post("Third")).json()).toBe(true);
        // The request is invalid.
        expect((await post("")).status).toBe(400);
        // The request is valid, and the arguments of the handler's call are not.
        expect((await post(" ")).status).toBe(500);
        expect(await (await fetch(backend.siteUrl + "/headlines")).json()).toEqual({
          title: "Morning",
          headlines: ["From one file!", "Alternate: Second", "Alternate: Third"],
        });
      });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "an action moves to Node.js and back without a change to its declaration or its callers",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "runtimes", backend);
      const client = new ConvexHttpClient(backend.url);
      const api = Convex.api<typeof App>();
      const digest = createHash("sha256").update("hello").digest("hex");
      for (const [live, runtime] of [
        [AppLive, "default"],
        [AppInNodeLive, "node"],
        [AppLive, "default"],
      ] as const) {
        yield* stack.deploy(
          Effect.gen(function* () {
            const container = yield* containerFor("Backend-runtimes", backend);
            return yield* App.deploy({
              backend: {
                url: Output.map(container.id, () => backend.url),
                adminKey: backend.adminKey,
              },
            });
          }).pipe(Effect.provide(live)),
        );
        const hash = (text: string) =>
          Effect.tryPromise(() => client.action(api.hash.sha256, { text }));
        expect(yield* hash("hello")).toEqual({ digest, runtime });
        const { cause } = yield* Effect.flip(hash(""));
        expect(cause).toMatchObject({ data: "Nothing to hash" });
      }
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "Effect UI follows a live query, and a command fails with the declared error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "effect-ui", backend);
      yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-effect-ui", backend);
          return yield* Tally.deploy({
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
          });
        }).pipe(Effect.provide(TallyLive)),
      );
      const api = Convex.api<typeof Tally>();
      class Total extends ConvexUI.Query<Total>()(api.tally.total) {}
      class Add extends ConvexUI.Mutation<Add>()(api.tally.add) {}
      class Check extends ConvexUI.Action<Check>()(api.check.run) {}
      yield* Effect.gen(function* () {
        const [add, check] = [yield* Add, yield* Check];
        // A bigint is a value of Convex and not of JSON.
        expect(yield* Total.get({ unit: "cup" })).toEqual({ unit: "cup", total: 0n });
        const next = yield* Total.changes({ unit: "cup" }).pipe(
          Stream.filter((result) => result._tag === "Success" && result.value.total === 2n),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* add({ unit: "cup", count: 2n });
        expect(Option.isSome(yield* Fiber.join(next))).toBe(true);
        expect(yield* Effect.flip(add({ unit: "cup", count: 0n }))).toEqual({
          _tag: "NothingToAdd",
          unit: "cup",
        });
        expect(yield* Effect.flip(check({}))).toMatchObject({
          _tag: "ConvexFunctionError",
          path: "check:run",
          message: expect.stringContaining("The check broke."),
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(Total.layer, Add.layer, Check.layer).pipe(
            Layer.provide(ConvexUI.layer(backend.url)),
            Layer.merge(Query.layer()),
          ),
        ),
      );
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a Convex.Server with tables and no functions still pushes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "tables", backend);
      const server = yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-tables", backend);
          return yield* Effect.gen(function* () {
            return yield* TablesOnly;
          }).pipe(
            Effect.provide(TablesLive),
            Convex.deployTo({
              backend: {
                url: Output.map(container.id, () => backend.url),
                adminKey: backend.adminKey,
              },
            }),
          );
        }),
      );
      // The URL is bound only by a push that succeeded.
      expect(server.url).toBe(backend.url);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a handler that uses what the server does not list fails and names the list",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "unlisted", backend);
      const server = yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-unlisted", backend);
          return yield* Unlisted.deploy({
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
          });
        }).pipe(Effect.provide(UnlistedLive)),
      );
      const client = new ConvexHttpClient(server.url);
      const api = Convex.api<typeof Unlisted>();
      const missing = (what: string, list: string) =>
        `The ${what} is not in \`${list}\` of "Unlisted".`;
      expect(yield* Effect.tryPromise(() => client.mutation(api.unlisted.use, {}))).toEqual([
        missing('table "headlines"', "schema"),
        missing('table "headlines"', "schema"),
        missing('function "press:read"', "functions"),
        missing('function "press:publish"', "functions"),
        missing('component "archive"', "components"),
        missing('component "shardedCounter"', "components"),
      ]);
      expect(
        yield* Effect.tryPromise(async (): Promise<unknown> =>
          (await fetch(backend.siteUrl + "/use")).json(),
        ),
      ).toEqual([missing('function "press:read"', "functions"), "worked"]);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a server mixes a native query with two independent mounts of one implementation",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "mounts", backend);
      const server = yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-mounts", backend);
          return yield* Library.deploy({
            env: { PM_LABEL: "Dinner" },
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
          });
        }).pipe(
          Effect.provide(LibraryLive),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SERVER_HEALTH: "available" }),
          ),
        ),
      );
      const client = new ConvexHttpClient(server.url);
      const api = Convex.api<typeof Library>();
      expect(
        yield* Effect.tryPromise(() => client.query(api.existing.greet, { name: "Reader" })),
      ).toBe("Hello Reader");
      yield* Effect.tryPromise(() => client.mutation(api.library.publish, {}));
      const read = (prefix: string) =>
        Effect.tryPromise(async (): Promise<unknown> =>
          (await fetch(backend.siteUrl + prefix + "/items")).json(),
        );
      expect(
        yield* Effect.tryPromise(async () =>
          (await fetch(backend.siteUrl + "/diagnostics/health")).json(),
        ),
      ).toBe("available");
      expect(yield* read("/am")).toEqual({ label: "Breakfast", items: ["morning: Sunrise"] });
      expect(yield* read("/pm")).toEqual({ label: "Dinner", items: ["evening: Sunset"] });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "an HTTP-only server registers individual HTTP actions without a separate router module",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "http-only", backend);
      yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-http-only", backend);
          return yield* HttpOnly.deploy({
            backend: {
              url: Output.map(container.id, () => backend.url),
              adminKey: backend.adminKey,
            },
          });
        }).pipe(
          Effect.provide(HttpOnlyLive),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SERVER_HEALTH: "ok" }),
          ),
        ),
      );
      yield* Effect.tryPromise(async () => {
        expect(await (await fetch(backend.siteUrl + "/health")).json()).toBe("ok");
        expect(await (await fetch(backend.siteUrl + "/app-version")).json()).toBe(1);
        const post = (body: string, { query = "", key = "hidden" } = {}) =>
          fetch(`${backend.siteUrl}/health${query}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-key": key },
            body,
          });
        const posted = JSON.stringify({ message: "posted" });
        expect(await (await post(posted)).json()).toBe("posted");
        const refused = async (response: Response) => {
          expect(response.status).toBe(400);
          expect(response.headers.get("content-type")).toBe("application/problem+json");
          return response.json();
        };
        const wrong = (path: string[], message: string) => ({
          type: "about:blank",
          status: 400,
          title: "Bad Request",
          detail: "Request validation failed",
          errors: [{ path, message }],
        });
        expect(await refused(await post("{}"))).toEqual(
          wrong(["payload", "message"], "Missing key"),
        );
        expect(await refused(await post('{"message":'))).toEqual(
          wrong(["payload"], "Expected a valid JSON body"),
        );
        expect(await refused(await post(posted, { query: "?times=x" }))).toEqual(
          wrong(["query", "times"], "Expected a finite number"),
        );
        // What the schema of a header expects can be a secret.
        expect(await refused(await post(posted, { key: "guess" }))).toEqual({
          type: "about:blank",
          status: 400,
          title: "Bad Request",
          detail: "A header is missing or invalid",
        });
        expect((await fetch(backend.siteUrl + "/missing")).status).toBe(404);
      });
      yield* stack.destroy();
    }),
  options,
);
