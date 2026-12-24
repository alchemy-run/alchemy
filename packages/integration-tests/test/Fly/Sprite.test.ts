import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sprites from "@distilled.cloud/fly-io/sprites";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import Box from "./fixtures/sprite.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (name: string) =>
  sprites.getSprite({ name }).pipe(
    Effect.as("found" as const),
    Effect.catchTag(["NotFound", "SpritesNotEnabled"], () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const fetchSpriteJson = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? res.json : Effect.fail(new Error(`sprite returned ${res.status}`)),
    ),
    Effect.retry({
      schedule: Schedule.exponential("500 millis"),
      times: 20,
    }),
    Effect.map((value) => value as { ok: boolean; text?: string }),
  );

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("Sprite", () => {
  test.provider(
    "listSprites returns sprites",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const listed = yield* sprites.listSprites({});
        expect(Array.isArray(listed.sprites)).toBe(true);

        yield* stack.destroy();
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:sprite", "live"], timeout: 90_000 },
  );

  test.provider(
    "list enumerates alchemy-owned sprites",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const provider = yield* Provider.findProvider(Fly.Sprite);
        const all = yield* provider.list();
        expect(Array.isArray(all)).toBe(true);

        yield* stack.destroy();
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:sprite", "live"], timeout: 90_000 },
  );

  test.provider(
    "create, serve, exec, checkpoint, and delete a sprite",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Box;
          }),
        );
        yield* expectFound(Fly.Sprite.lookup({ name: deployed.name }), deployed, {
          // The bundled program's hash is this stack's record, not Fly's.
          ignore: ["code"],
        });

        expect(deployed.spriteId).toEqual(expect.any(String));
        expect(deployed.spriteId.length).toBeGreaterThan(0);
        expect(deployed.name).toEqual(expect.any(String));
        expect(deployed.name.length).toBeGreaterThan(0);
        expect(deployed.url).toEqual(expect.any(String));
        expect(deployed.url).toContain("sprites.app");
        expect(["cold", "warm", "running"]).toContain(deployed.status);
        expect(deployed.urlAuth).toEqual("public");
        expect(deployed.code.hash).toEqual(expect.any(String));
        expect(deployed.code.hash.length).toBeGreaterThan(0);

        const fetched = yield* sprites.getSprite({
          name: deployed.name,
        });
        expect(fetched.name).toEqual(deployed.name);
        expect(fetched.url_settings?.auth).toEqual("public");

        const provider = yield* Provider.findProvider(Fly.Sprite);
        const all = yield* provider.list();
        const found = all.find((sprite) => sprite.name === deployed.name);
        expect(found).toBeDefined();
        expect(found?.urlAuth).toEqual("public");

        const body = yield* fetchSpriteJson(deployed.url);
        expect(body.ok).toEqual(true);

        const echoed = yield* Fly.collectExec(
          sprites.execCommand({
            name: deployed.name,
            cmd: ["echo", "sprite-exec"],
          }),
        );
        expect(echoed.exit_code).toEqual(0);
        expect(echoed.stdout).toContain("sprite-exec");

        const events = yield* sprites.createCheckpoint({
          name: deployed.name,
          comment: "alchemy-test",
        });
        expect(Array.isArray(events)).toBe(true);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(deployed.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:sprite", "live"], timeout: 180_000 },
  );

  test.provider(
    "single-quotes env file at mode 0600, preserves PORT, and redeploys on env and port changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const path = yield* Path.Path;
        const spriteEnvMain = path.resolve(import.meta.dirname, "fixtures/sprite-env.ts");
        const deployEnvSprite = (opts: { port: number; env: Record<string, string> }) => {
          class EnvBox extends Fly.Sprite<EnvBox>()(
            "EnvBox",
            {
              main: spriteEnvMain,
              urlAuth: "public",
              port: opts.port,
              env: opts.env,
              build: {
                input: {
                  // Function-valued `external` must not crash Sprite bundling.
                  external: (id) => id === "node:test",
                },
              },
            },
            Effect.gen(function* () {
              return {};
            }),
          ) {}
          return stack.deploy(
            Effect.gen(function* () {
              return yield* EnvBox;
            }),
          );
        };

        const fetchEnv = (url: string) =>
          HttpClient.get(`${url}/env`).pipe(
            Effect.flatMap((res) =>
              res.status === 200
                ? res.json
                : Effect.fail(new Error(`sprite returned ${res.status}`)),
            ),
            Effect.retry({
              schedule: Schedule.exponential("500 millis"),
              times: 20,
            }),
            Effect.map(
              (value) =>
                value as {
                  DOLLAR: string | null;
                  CMD: string | null;
                  QUOTE: string | null;
                  MULTI: string | null;
                  PORT: string | null;
                  EXTRA: string | null;
                },
            ),
          );

        const baseEnv = {
          DOLLAR: "a$b$HOME",
          CMD: "$(echo PWNED)",
          QUOTE: "it's",
          MULTI: "line1\nline2",
          PORT: "9999",
        };
        const first = yield* deployEnvSprite({ port: 3000, env: baseEnv });

        const modeResult = yield* Fly.collectExec(
          sprites.execCommand({
            name: first.name,
            cmd: ["stat", "-c", "%a", "/home/sprite/alchemy/env"],
          }),
        );
        expect(modeResult.exit_code).toEqual(0);
        expect(modeResult.stdout.trim()).toEqual("600");

        const firstEnv = yield* fetchEnv(first.url);
        expect(firstEnv).toEqual({
          DOLLAR: "a$b$HOME",
          CMD: "$(echo PWNED)",
          QUOTE: "it's",
          MULTI: "line1\nline2",
          PORT: "3000",
          EXTRA: null,
        });

        // Updating only `env` must change `code.hash` and redeploy the service.
        const second = yield* deployEnvSprite({
          port: 3000,
          env: { ...baseEnv, EXTRA: "updated-env" },
        });
        expect(second.code.hash).not.toEqual(first.code.hash);
        const secondEnv = yield* fetchEnv(second.url).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (env) => env.EXTRA === "updated-env",
            times: 15,
          }),
        );
        expect(secondEnv.EXTRA).toEqual("updated-env");
        expect(secondEnv.PORT).toEqual("3000");

        // Updating only `port` must change `code.hash`, update http_port, and restart.
        const third = yield* deployEnvSprite({
          port: 3001,
          env: { ...baseEnv, EXTRA: "updated-env" },
        });
        expect(third.code.hash).not.toEqual(second.code.hash);
        const thirdEnv = yield* fetchEnv(third.url).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (env) => env.PORT === "3001",
            times: 15,
          }),
        );
        expect(thirdEnv.PORT).toEqual("3001");

        const services = yield* sprites.listServices({ name: third.name });
        const alchemyService = services.find((service) => service.name === "alchemy");
        expect(alchemyService?.http_port).toEqual(3001);

        yield* stack.destroy();
        expect(yield* waitUntilGone(first.name)).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:sprite", "live"], timeout: 240_000 },
  );

  test.provider(
    "rejects invalid Sprite env keys before creating a Sprite",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const path = yield* Path.Path;
        const spriteEnvMain = path.resolve(import.meta.dirname, "fixtures/sprite-env.ts");
        class BadEnvBox extends Fly.Sprite<BadEnvBox>()(
          "BadEnvBox",
          {
            main: spriteEnvMain,
            env: { "BAD-KEY": "1" },
          },
          Effect.gen(function* () {
            return {};
          }),
        ) {}

        const failed = yield* Effect.result(
          stack.deploy(
            Effect.gen(function* () {
              return yield* BadEnvBox;
            }),
          ),
        );
        expect(Result.isFailure(failed)).toBe(true);
        if (Result.isFailure(failed)) {
          expect(failed.failure).toMatchObject({ _tag: "Fly.InvalidSpriteEnvKey", key: "BAD-KEY" });
        }

        yield* stack.destroy();
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:sprite", "live"], timeout: 60_000 },
  );
});
