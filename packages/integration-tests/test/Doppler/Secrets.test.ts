import * as Doppler from "@alchemy.run/doppler";
import { describe, expect, it } from "@alchemy.run/test";
import * as TestCore from "@alchemy.run/test/Core";
import { inMemoryState, Secrets, Stack, type StackSecrets } from "alchemy";
import { AuthError } from "alchemy/Auth/AuthProvider";
import { deploy } from "alchemy/Deploy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

const options = { providers: Layer.empty, state: inMemoryState() };

// Config is loaded while the stack is evaluated. No cloud resources or secret
// values are returned as stack outputs, and state stays in memory.
const runStack = <A>(
  secrets: StackSecrets,
  body: Effect.Effect<A, Config.ConfigError>,
  client?: HttpClient.HttpClient,
  stage = "test",
) => {
  const stack = Stack("doppler-secrets", { ...options, secrets }, body);
  return TestCore.toEffect(
    deploy({
      stack:
        client === undefined
          ? stack
          : stack.pipe(Effect.provideService(HttpClient.HttpClient, client)),
      stage,
    }),
    options,
  );
};

// The stack reports a secrets provider's failure as a ConfigError; return the provider's own error.
const providerError = (error: unknown) =>
  error instanceof Config.ConfigError && error.cause._tag === "SourceError"
    ? error.cause.cause
    : error;

// Tests using this helper hold the process-wide exclusive lock.
const withEnv = <A, E, R>(
  values: Record<string, string | undefined>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(
        Object.keys(values).map((key) => [key, process.env[key]]),
      );
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      return previous;
    }),
    (previous) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }),
  ).pipe(Effect.andThen(effect), Effect.scoped);

/** Answers every Doppler request with a JSON body and records what was sent. */
const dopplerHttp = (body: unknown, status = 200) => {
  const requests: Array<{ url: URL; authorization: string | undefined }> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      requests.push({ url, authorization: request.headers.authorization });
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
  return { requests, client };
};

describe("Doppler offline", { tags: ["unit", "local"] }, () => {
  it.effect(
    "requests only the selected keys and loads them into Config",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const { requests, client } = dopplerHttp({
            EXAMPLE: "example-value",
            OTHER: "other-value",
            EMPTY: "",
            UNRELATED: "unrelated-value",
          });
          const result = yield* runStack(
            [
              Doppler.Secrets({
                project: "sample",
                config: "dev",
                keys: ["EXAMPLE", "OTHER", "EMPTY"],
              }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            Effect.gen(function* () {
              const example = yield* Config.Redacted("EXAMPLE");
              const other = yield* Config.Redacted("OTHER");
              const empty = yield* Config.String("EMPTY");
              const unrelated = yield* Config.option(Config.String("UNRELATED"));
              return {
                example: Redacted.value(example),
                other: Redacted.value(other),
                empty,
                unrelated,
              };
            }),
            client,
          );
          expect(result.example).toBe("example-value");
          expect(result.other).toBe("other-value");
          expect(result.empty).toBe("");
          expect(Option.isNone(result.unrelated)).toBe(true);
          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(request?.url.origin).toBe("https://api.doppler.com");
          expect(request?.url.pathname).toBe("/v3/configs/config/secrets/download");
          expect(request?.url.search).toBe(
            "?project=sample&config=dev&format=json&secrets=EXAMPLE%2COTHER%2CEMPTY",
          );
          expect(request?.url.searchParams.get("secrets")).toBe("EXAMPLE,OTHER,EMPTY");
          expect(request?.authorization).toBe("Bearer test-token");
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "loads the whole config when keys are omitted",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const { requests, client } = dopplerHttp({
            EXAMPLE: "example-value",
            UNRELATED: "unrelated-value",
          });
          const result = yield* runStack(
            [
              Doppler.Secrets({ project: "sample", config: "dev" }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            Effect.gen(function* () {
              const example = yield* Config.Redacted("EXAMPLE");
              const unrelated = yield* Config.Redacted("UNRELATED");
              return {
                example: Redacted.value(example),
                unrelated: Redacted.value(unrelated),
              };
            }),
            client,
          );
          expect(result).toEqual({
            example: "example-value",
            unrelated: "unrelated-value",
          });
          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(request?.url.search).toBe("?project=sample&config=dev&format=json");
          expect(request?.url.searchParams.has("secrets")).toBe(false);
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "fails when a requested key is missing without leaking secret values",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const { requests, client } = dopplerHttp({
            EXAMPLE: "example-value",
            UNRELATED: "unrelated-value",
          });
          const result = yield* runStack(
            [
              Doppler.Secrets({
                project: "sample",
                config: "dev",
                keys: ["EXAMPLE", "MISSING"],
              }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            Effect.void,
            client,
          ).pipe(Effect.result);
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result)) {
            const error = providerError(result.failure);
            expect(error).toBeInstanceOf(Doppler.DopplerSecretsError);
            const message = String(result.failure);
            expect(message).toContain("MISSING");
            expect(message).toContain("project 'sample' config 'dev'");
            expect(message).not.toContain("example-value");
            expect(message).not.toContain("unrelated-value");
            expect(JSON.stringify(error)).not.toContain("example-value");
            expect(JSON.stringify(error)).not.toContain("unrelated-value");
          }
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url.search).toBe(
            "?project=sample&config=dev&format=json&secrets=EXAMPLE%2CMISSING",
          );
          expect(requests[0]?.url.searchParams.get("secrets")).toBe("EXAMPLE,MISSING");
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "rejects invalid key selections before resolving credentials or sending a request",
    () =>
      withEnv(
        { DOPPLER_TOKEN: undefined, DOPPLER_IDENTITY_ID: undefined, CI: "true" },
        Effect.gen(function* () {
          const invalidKeys: ReadonlyArray<{ keys: readonly string[]; fragment: string }> = [
            { keys: [], fragment: "at least one key" },
            { keys: [""], fragment: "empty key name" },
            { keys: ["   "], fragment: "empty key name" },
            { keys: ["A,B"], fragment: "comma" },
            { keys: ["A\nB"], fragment: "comma" },
          ];
          for (const { keys, fragment } of invalidKeys) {
            const { requests, client } = dopplerHttp({ EXAMPLE: "example-value" });
            const result = yield* runStack(
              [
                Doppler.Secrets({ project: "sample", config: "dev", keys }),
                Secrets.ProcessEnv({ disabled: true }),
              ],
              Effect.void,
              client,
            ).pipe(Effect.result);
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              const error = providerError(result.failure);
              expect(error).toBeInstanceOf(AuthError);
              const message = String(result.failure);
              expect(message).toContain("keys");
              expect(message).toContain(fragment);
              expect(message).not.toContain("credentials are missing");
            }
            expect(requests).toHaveLength(0);
          }
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "rejects malformed responses without leaking response values",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const malformedResponses: ReadonlyArray<{ body: unknown; sentinel?: string }> = [
            { body: { EXAMPLE: { secret: "SECRET_SENTINEL" } }, sentinel: "SECRET_SENTINEL" },
            { body: "not-an-object", sentinel: "not-an-object" },
            { body: ["SECRET_SENTINEL"], sentinel: "SECRET_SENTINEL" },
            { body: null },
          ];
          for (const { body, sentinel } of malformedResponses) {
            const { requests, client } = dopplerHttp(body);
            const result = yield* runStack(
              [
                Doppler.Secrets({
                  project: "sample",
                  config: "dev",
                  keys: ["EXAMPLE"],
                }),
                Secrets.ProcessEnv({ disabled: true }),
              ],
              Effect.void,
              client,
            ).pipe(Effect.result);
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              const error = providerError(result.failure);
              expect(error).toBeInstanceOf(Doppler.DopplerSecretsError);
              if (sentinel !== undefined) {
                const message = String(result.failure);
                expect(message).not.toContain(sentinel);
                expect(JSON.stringify(error)).not.toContain(sentinel);
              }
            }
            expect(requests).toHaveLength(1);
            expect(requests[0]?.url.searchParams.get("secrets")).toBe("EXAMPLE");
          }
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "keeps prototype-pollution keys out of the loaded config",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const polluted: Record<string, string> = JSON.parse(
            '{"EXAMPLE":"example-value","__proto__":"proto-value","constructor":"constructor-value","prototype":"prototype-value"}',
          );
          const { requests, client } = dopplerHttp(polluted);
          const result = yield* runStack(
            [
              Doppler.Secrets({
                project: "sample",
                config: "dev",
                keys: ["EXAMPLE"],
              }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            Effect.gen(function* () {
              const example = yield* Config.Redacted("EXAMPLE");
              const proto = yield* Config.option(Config.String("__proto__"));
              const constructor = yield* Config.option(Config.String("constructor"));
              const prototype = yield* Config.option(Config.String("prototype"));
              return {
                example: Redacted.value(example),
                proto,
                constructor,
                prototype,
              };
            }),
            client,
          );
          expect(result.example).toBe("example-value");
          expect(Option.isNone(result.proto)).toBe(true);
          expect(Option.isNone(result.constructor)).toBe(true);
          expect(Option.isNone(result.prototype)).toBe(true);
          const probe: Record<string, unknown> = {};
          expect(probe.polluted).toBeUndefined();
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url.searchParams.get("secrets")).toBe("EXAMPLE");
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "deduplicates repeated keys in the query and loads the key once",
    () =>
      withEnv(
        { DOPPLER_TOKEN: "test-token" },
        Effect.gen(function* () {
          const { requests, client } = dopplerHttp({ EXAMPLE: "example-value" });
          const result = yield* runStack(
            [
              Doppler.Secrets({
                project: "sample",
                config: "dev",
                keys: ["EXAMPLE", "EXAMPLE"],
              }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            Config.Redacted("EXAMPLE").pipe(Effect.map((value) => Redacted.value(value))),
            client,
          );
          expect(result).toBe("example-value");
          expect(requests).toHaveLength(1);
          const [request] = requests;
          expect(request?.url.search).toBe(
            "?project=sample&config=dev&format=json&secrets=EXAMPLE",
          );
          expect(request?.url.searchParams.get("secrets")).toBe("EXAMPLE");
        }),
      ),
    { exclusive: true, retry: 0 },
  );
});
