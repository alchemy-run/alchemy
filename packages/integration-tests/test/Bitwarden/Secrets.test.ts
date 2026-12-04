import * as Bitwarden from "@alchemy.run/bitwarden";
import { describe, expect, it } from "@alchemy.run/test";
import * as TestCore from "@alchemy.run/test/Core";
import { inMemoryState, Secrets, Stack, Stage, type StackSecrets } from "alchemy";
import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

const id = "1fe77eb8-9229-4260-8428-c3a6cad03fd2";
const otherId = "a25fb201-d573-4050-99c3-4a99b843965e";
const session = "fixture-session";
const options = { providers: Layer.empty, state: inMemoryState() };
const version = "2026.11.1\n";
const item = {
  id,
  login: { username: "fixture-user", password: "fixture-password" },
  notes: "",
  fields: [{ name: "key", type: 1, value: "fixture-custom" }],
};
const selected = Bitwarden.SecretReferences({
  references: { PASSWORD: { itemId: id, field: "password" } },
});

const handle = (text: string, exit = 0) => {
  const stdout = Stream.make(new TextEncoder().encode(text));
  const code = ChildProcessSpawner.ExitCode(exit);
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1234),
    stdout,
    stderr: Stream.empty,
    all: stdout,
    stdin: Sink.drain,
    exitCode: Effect.succeed(code),
    exitStatus: Effect.succeed({ _tag: "Exited", code }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const fakeCli = (
  run: (
    command: ChildProcess.StandardCommand,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle, PlatformError.PlatformError>,
) => {
  const calls: ChildProcess.StandardCommand[] = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) {
      return Effect.die("Expected a direct Bitwarden command");
    }
    calls.push(command);
    return run(command);
  });
  return { spawner, calls };
};

const runStack = (
  secrets: StackSecrets,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  body: Effect.Effect<void, Config.ConfigError> = Effect.void,
  stage = "test",
) =>
  TestCore.toEffect(
    Stack("BitwardenTest", { ...options, secrets }, body).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Stage, stage),
    ),
    options,
  ).pipe(Effect.asVoid);

// Tests that set process variables take the runner's exclusive lock.
const withEnv = <A, E, R>(
  values: Record<string, string | undefined>,
  effect: Effect.Effect<A, E, R>,
) => {
  const set = (entries: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(
        Object.keys(values).map((key) => [key, process.env[key]]),
      );
      set(values);
      return previous;
    }),
    (previous) => Effect.sync(() => set(previous)),
  ).pipe(Effect.andThen(effect), Effect.scoped);
};

const withSession = <A, E, R>(value: string | undefined, effect: Effect.Effect<A, E, R>) =>
  withEnv({ BW_SESSION: value }, effect);

const providerError = (error: unknown) =>
  error instanceof Config.ConfigError && error.cause._tag === "SourceError"
    ? error.cause.cause
    : error;

const exclusive = { exclusive: true, retry: 0 } as const;

describe("Bitwarden secret references", { tags: ["unit", "local"] }, () => {
  it.effect(
    "reads selected fields, deduplicates item IDs and reloads each stage",
    () => {
      const { spawner, calls } = fakeCli(({ args }) =>
        Effect.succeed(
          handle(args[0] === "--version" ? version : JSON.stringify({ ...item, id: args[2] })),
        ),
      );
      const prior = ConfigProvider.layerAdd(
        ConfigProvider.fromUnknown({ BW_SESSION: "injected-session", PASSWORD: "prior-password" }),
        { asPrimary: true },
      );
      const provider = Bitwarden.SecretReferences(({ stage }) => ({
        references: {
          PASSWORD: { itemId: stage === "production" ? otherId : id, field: "password" },
          API_KEY: { itemId: id.toUpperCase(), field: { custom: "key" } },
          USER_NAME: { itemId: id, field: "username" },
          EMPTY_NOTE: { itemId: id, field: "notes" },
        },
      }));
      const values = Effect.gen(function* () {
        expect(Redacted.value(yield* Config.Redacted("PASSWORD"))).toBe("fixture-password");
        expect(Redacted.value(yield* Config.Redacted("API_KEY"))).toBe("fixture-custom");
        expect(Redacted.value(yield* Config.Redacted("USER_NAME"))).toBe("fixture-user");
        expect(Redacted.value(yield* Config.Redacted("EMPTY_NOTE"))).toBe("");
        expect(Option.isNone(yield* Config.option(Config.Redacted("key")))).toBe(true);
      });
      return withEnv(
        { BW_SESSION: session, bw_quiet: "true", Bw_CleanExit: "1" },
        Effect.gen(function* () {
          const secrets = [prior, provider, Secrets.ProcessEnv({ disabled: true })];
          yield* runStack(secrets, spawner, values);
          yield* runStack(secrets, spawner, values, "production");
          expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
            ["bw", "--version"],
            ["bw", "get", "item", id, "--nointeraction"],
            ["bw", "--version"],
            ["bw", "get", "item", otherId, "--nointeraction"],
            ["bw", "get", "item", id, "--nointeraction"],
          ]);
          for (const call of calls) {
            expect(call.options).toMatchObject({
              shell: false,
              extendEnv: true,
              stdin: "ignore",
              stderr: "ignore",
            });
            const env = call.options.env;
            expect(env).toMatchObject({
              BW_RESPONSE: undefined,
              BW_QUIET: undefined,
              BW_CLEANEXIT: undefined,
              BITWARDENCLI_DEBUG: undefined,
            });
            for (const name of Object.keys(process.env)) {
              if (["BW_QUIET", "BW_CLEANEXIT"].includes(name.toUpperCase())) {
                expect(Object.hasOwn(env ?? {}, name)).toBe(true);
                expect(env?.[name]).toBeUndefined();
              }
            }
            const childSession = env?.BW_SESSION;
            if (call.args[0] === "get") {
              expect(
                Redacted.isRedacted(childSession) ? Redacted.value(childSession) : childSession,
              ).toBe(session);
            } else {
              expect(childSession).toBeUndefined();
            }
          }
        }),
      );
    },
    exclusive,
  );

  it.effect("skips processes for discovery and an empty reference map", () => {
    const { spawner, calls } = fakeCli(() => Effect.die("Unexpected spawn"));
    return Effect.gen(function* () {
      yield* runStack(
        Bitwarden.SecretReferences(() => {
          throw new Error("Discovery evaluated the options");
        }),
        spawner,
      ).pipe(Effect.provideService(SuppressMissingProviderConfig, true));
      yield* runStack(Bitwarden.SecretReferences({ references: {} }), spawner);
      expect(calls).toEqual([]);
    });
  });

  for (const token of [undefined, "  "]) {
    it.effect(
      `fails a ${token === undefined ? "missing" : "blank"} session before spawning`,
      () => {
        const { spawner, calls } = fakeCli(() => Effect.die("Unexpected spawn"));
        return withSession(
          token,
          Effect.gen(function* () {
            const error = yield* runStack(selected, spawner).pipe(Effect.flip);
            expect(providerError(error)).toMatchObject({ reason: "MissingSession" });
            expect(calls).toEqual([]);
          }),
        );
      },
      exclusive,
    );
  }

  for (const [label, reason, stdout, exit] of [
    ["old CLI version", "UnsupportedCli", "2026.7.0", 0],
    ["nonzero command exit", "CommandFailed", JSON.stringify(item), 1],
    ["malformed JSON", "InvalidItem", "fixture-private-response", 0],
    ["wrong item ID", "InvalidItem", JSON.stringify({ ...item, id: otherId }), 0],
    ["unreadable field", "MissingField", JSON.stringify({ ...item, login: { password: null } }), 0],
    [
      "duplicate field",
      "AmbiguousField",
      JSON.stringify({ ...item, fields: [...item.fields, ...item.fields] }),
      0,
    ],
  ] as const) {
    it.effect(
      `rejects ${label} without installing partial config`,
      () => {
        const { spawner, calls } = fakeCli(({ args }) =>
          Effect.succeed(
            args[0] === "--version"
              ? handle(reason === "UnsupportedCli" ? stdout : version)
              : args[2] === otherId
                ? handle(JSON.stringify({ ...item, id: otherId }))
                : handle(stdout, exit),
          ),
        );
        const secrets = Bitwarden.SecretReferences({
          references: {
            VALID: { itemId: otherId, field: "password" },
            PRIMARY: {
              itemId: id,
              field: reason === "AmbiguousField" ? { custom: "key" } : "password",
            },
          },
        });
        return withSession(
          session,
          Effect.gen(function* () {
            let ran = false;
            const error = yield* runStack(
              secrets,
              spawner,
              Effect.sync(() => {
                ran = true;
              }),
            ).pipe(Effect.flip);
            expect(ran).toBe(false);
            expect(providerError(error)).toBeInstanceOf(Bitwarden.BitwardenError);
            expect(providerError(error)).toMatchObject({ reason });
            expect(calls.length).toBe(reason === "UnsupportedCli" ? 1 : 3);
            expect(String(error)).not.toContain("fixture-private-response");
            expect(String(error)).not.toContain(session);
            expect(String(error)).not.toContain("fixture-password");
          }),
        );
      },
      exclusive,
    );
  }

  it.effect("rejects a flag-shaped item ID before invoking the CLI", () => {
    const { spawner, calls } = fakeCli(() => Effect.die("Unexpected spawn"));
    return Effect.gen(function* () {
      const error = yield* runStack(
        Bitwarden.SecretReferences({
          references: { PASSWORD: { itemId: "--help", field: "password" } },
        }),
        spawner,
      ).pipe(Effect.flip);
      expect(providerError(error)).toMatchObject({
        reason: "InvalidReference",
        configKey: "PASSWORD",
      });
      expect(calls).toEqual([]);
    });
  });

  it.effect(
    "reports a missing CLI without the platform error details",
    () => {
      const { spawner } = fakeCli(() =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
            description: "fixture-private-description",
          }),
        ),
      );
      return withSession(
        session,
        Effect.gen(function* () {
          const error = yield* runStack(selected, spawner).pipe(Effect.flip);
          expect(providerError(error)).toMatchObject({ reason: "CliUnavailable" });
          expect(String(error)).not.toContain("fixture-private-description");
        }),
      );
    },
    exclusive,
  );

  it.effect(
    "reports the config key when a read times out",
    () =>
      withSession(
        session,
        Effect.gen(function* () {
          const started = yield* Latch.make();
          const { spawner } = fakeCli(({ args }) =>
            args[0] === "--version"
              ? Effect.succeed(handle(version))
              : started.open.pipe(Effect.andThen(Effect.never)),
          );
          const fiber = yield* runStack(selected, spawner).pipe(Effect.flip, Effect.forkChild);
          yield* started.await;
          yield* TestClock.adjust("30 seconds");
          const error = yield* Fiber.join(fiber);
          expect(providerError(error)).toMatchObject({ reason: "TimedOut", configKey: "PASSWORD" });
        }),
      ),
    exclusive,
  );
});
