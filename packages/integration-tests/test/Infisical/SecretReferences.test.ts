import * as Infisical from "@alchemy.run/infisical";
import { describe, expect, it } from "@alchemy.run/test";
import * as TestCore from "@alchemy.run/test/Core";
import { inMemoryState, Secrets, Stack, Stage, type StackSecrets } from "alchemy";
import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

const options = { providers: Layer.empty, state: inMemoryState() };
const projectId = "6a5fa4b9-6d1f-4de7-9230-9849e34cab57";
const projectSlug = "fixture-project";
const token = "fixture-access-token";
const cloud = "https://us.infisical.com";
const selfHosted = "https://secrets.example.test";
const timestamp = "2026-01-01T00:00:00.000Z";

const project = {
  id: projectId,
  _id: projectId,
  slug: projectSlug,
  name: "Fixture",
  type: "secret-manager",
  orgId: "fixture-org",
  createdAt: timestamp,
  updatedAt: timestamp,
  environments: [],
  deletedEnvironments: [],
};

const secret = (name: string, value: string, path: string, hidden = false) => ({
  secret: {
    id: "fixture-secret",
    _id: "fixture-secret",
    workspace: projectId,
    environment: "prod",
    version: 1,
    type: "shared",
    secretKey: name,
    secretValue: value,
    secretComment: "",
    createdAt: timestamp,
    updatedAt: timestamp,
    secretValueHidden: hidden,
    secretPath: path,
  },
});

const requests = (respond: (url: URL) => Response) => {
  const seen: Array<{ method: string; url: URL; authorization: string | undefined }> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      seen.push({ method: request.method, url, authorization: request.headers.authorization });
      return HttpClientResponse.fromWeb(request, respond(url));
    }),
  );
  return { seen, client };
};

const runStack = (
  secrets: StackSecrets,
  client: HttpClient.HttpClient,
  body: Effect.Effect<void, Config.ConfigError> = Effect.void,
) =>
  TestCore.toEffect(
    Stack("infisical-secret-references", { ...options, secrets }, body).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(Stage, "production"),
    ),
    options,
  ).pipe(Effect.asVoid);

const providerError = (error: unknown) =>
  error instanceof Config.ConfigError && error.cause._tag === "SourceError"
    ? error.cause.cause
    : error;

// Bootstrap credentials are read from the process environment. Each of these
// tests holds the runner's exclusive lock and restores the shell after use.
const withEnv = <A, E, R>(
  env: Record<string, string | undefined>,
  effect: Effect.Effect<A, E, R>,
) => {
  const setEnv = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
      setEnv(env);
      return previous;
    }),
    (previous) => Effect.sync(() => setEnv(previous)),
  ).pipe(Effect.andThen(effect), Effect.scoped);
};

const withCredentials = <A, E, R>(apiUrl: string | undefined, effect: Effect.Effect<A, E, R>) =>
  withEnv({ INFISICAL_TOKEN: token, INFISICAL_API_URL: apiUrl }, effect);

describe("Infisical SecretReferences", { tags: ["unit", "local"] }, () => {
  for (const [host, apiUrl, projectSelector] of [
    [cloud, undefined, projectId],
    [selfHosted, selfHosted, projectSlug],
  ] as const) {
    it.effect(
      `loads named secrets from ${host}`,
      () => {
        const { client, seen } = requests(({ pathname }) => {
          switch (pathname) {
            case `/api/v1/projects/slug/${projectSlug}`:
              return Response.json(project);
            case "/api/v4/secrets/PRIMARY_URL":
              return Response.json(secret("PRIMARY_URL", "fixture-url", "/database"));
            case "/api/v4/secrets/EMPTY_SECRET":
              return Response.json(secret("EMPTY_SECRET", "", "/"));
            default:
              throw new Error(`Unexpected Infisical request: ${pathname}`);
          }
        });
        return withCredentials(
          apiUrl,
          Effect.gen(function* () {
            yield* runStack(
              [
                Infisical.SecretReferences(({ stage }) => ({
                  project: projectSelector,
                  environment: stage === "production" ? "prod" : "dev",
                  references: {
                    DATABASE_URL: { name: "PRIMARY_URL", path: "/database" },
                    EMPTY: { name: "EMPTY_SECRET" },
                  },
                })),
                Secrets.ProcessEnv({ disabled: true }),
              ],
              client,
              Effect.gen(function* () {
                expect(Redacted.value(yield* Config.Redacted("DATABASE_URL"))).toBe("fixture-url");
                expect(Redacted.value(yield* Config.Redacted("EMPTY"))).toBe("");
                expect(Option.isNone(yield* Config.option(Config.Redacted("PRIMARY_URL")))).toBe(
                  true,
                );
              }),
            );

            expect(seen.map(({ url }) => url.pathname)).toEqual([
              ...(projectSelector === projectSlug ? [`/api/v1/projects/slug/${projectSlug}`] : []),
              "/api/v4/secrets/PRIMARY_URL",
              "/api/v4/secrets/EMPTY_SECRET",
            ]);
            for (const { method, url, authorization } of seen) {
              expect(method).toBe("GET");
              expect(url.origin).toBe(host);
              expect(authorization).toBe(`Bearer ${token}`);
              if (url.pathname.startsWith("/api/v4/secrets/")) {
                expect(Object.fromEntries(url.searchParams)).toEqual({
                  projectId,
                  environment: "prod",
                  secretPath: url.pathname.endsWith("/PRIMARY_URL") ? "/database" : "/",
                  type: "shared",
                  includeImports: "true",
                  expandSecretReferences: "true",
                  viewSecretValue: "true",
                });
              }
            }
          }),
        );
      },
      { exclusive: true, retry: 0 },
    );
  }

  it.effect(
    "lets later named references override values from the folder provider",
    () => {
      const { client, seen } = requests(({ pathname }) => {
        switch (pathname) {
          case "/api/v4/secrets":
            return Response.json({
              secrets: [
                secret("DATABASE_URL", "folder-value", "/").secret,
                { ...secret("PERSONAL_CONFIG", "personal-value", "/").secret, type: "personal" },
              ],
            });
          case "/api/v4/secrets/PRIMARY_URL":
            return Response.json(secret("PRIMARY_URL", "reference-value", "/database"));
          default:
            throw new Error(`Unexpected Infisical request: ${pathname}`);
        }
      });
      const scope = { project: projectId, environment: "prod" };
      return withCredentials(
        selfHosted,
        Effect.gen(function* () {
          yield* runStack(
            [
              Infisical.Secrets(scope),
              Infisical.SecretReferences({
                ...scope,
                references: { DATABASE_URL: { name: "PRIMARY_URL", path: "/database" } },
              }),
              Secrets.ProcessEnv({ disabled: true }),
            ],
            client,
            Effect.gen(function* () {
              expect(Redacted.value(yield* Config.Redacted("DATABASE_URL"))).toBe(
                "reference-value",
              );
              expect(Redacted.value(yield* Config.Redacted("PERSONAL_CONFIG"))).toBe(
                "personal-value",
              );
            }),
          );
          expect(seen[0]?.url.searchParams.get("includePersonalOverrides")).toBe("true");
        }),
      );
    },
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "reads each folder and name once per stack load",
    () => {
      let rootReads = 0;
      const { client, seen } = requests((url) => {
        const path = url.searchParams.get("secretPath") ?? "";
        const value = path === "/" ? `root-${++rootReads}` : "";
        return Response.json(
          secret("SERVICE_TOKEN", value, path === "/" ? path : "/import-source"),
        );
      });
      const references = Infisical.SecretReferences({
        project: projectId,
        environment: "prod",
        references: {
          ROOT_TOKEN: { name: "SERVICE_TOKEN" },
          ROOT_ALIAS: { name: "SERVICE_TOKEN", path: "/" },
          FOLDER_TOKEN: { name: "SERVICE_TOKEN", path: "/api" },
          FOLDER_ALIAS: { name: " SERVICE_TOKEN ", path: " /api// " },
        },
      });
      return withCredentials(
        selfHosted,
        Effect.gen(function* () {
          for (const root of ["root-1", "root-2"]) {
            yield* runStack(
              [references, Secrets.ProcessEnv({ disabled: true })],
              client,
              Effect.gen(function* () {
                expect(Redacted.value(yield* Config.Redacted("ROOT_TOKEN"))).toBe(root);
                expect(Redacted.value(yield* Config.Redacted("ROOT_ALIAS"))).toBe(root);
                expect(Redacted.value(yield* Config.Redacted("FOLDER_TOKEN"))).toBe("");
                expect(Redacted.value(yield* Config.Redacted("FOLDER_ALIAS"))).toBe("");
              }),
            );
          }
          expect(seen.map(({ url }) => url.searchParams.get("secretPath"))).toEqual([
            "/",
            "/api",
            "/",
            "/api",
          ]);
        }),
      );
    },
    { exclusive: true, retry: 0 },
  );

  for (const [failure, reason, message, response] of [
    [
      "is missing",
      "Unavailable",
      "could not read",
      () => Response.json({ message: "fixture-private-error" }, { status: 404 }),
    ],
    [
      "has a hidden value",
      "Hidden",
      "withheld the value",
      () => Response.json(secret("SECOND", "fixture-private-error", "/", true)),
    ],
    [
      "is rate limited",
      "RateLimited",
      "rate limit exceeded",
      () => Response.json({ message: "fixture-private-error" }, { status: 429 }),
    ],
    ...[
      ["omits the secret", { unrelated: "fixture-private-error" }],
      ["omits the value", { secret: { secretValueHidden: false } }],
      ["returns a nonstring value", { secret: { secretValueHidden: false, secretValue: 42 } }],
      ["omits the value visibility", { secret: { secretValue: "fixture-private-error" } }],
      [
        "omits the name",
        { secret: { secretValueHidden: false, secretValue: "fixture-private-error" } },
      ],
      ["returns a different name", secret("WRONG", "fixture-private-error", "/")],
    ].map(
      ([failure, payload]) =>
        [
          failure,
          "Unavailable",
          "did not return a readable secret value",
          () => Response.json(payload),
        ] as const,
    ),
  ] as const) {
    it.effect(
      `fails the stack when a reference ${failure}`,
      () => {
        const { client, seen } = requests(({ pathname }) =>
          pathname.endsWith("/FIRST")
            ? Response.json(secret("FIRST", "fixture-value", "/"))
            : response(),
        );
        return withCredentials(
          selfHosted,
          Effect.gen(function* () {
            let ranStack = false;
            const result = yield* runStack(
              Infisical.SecretReferences({
                project: projectId,
                environment: "prod",
                references: { FIRST_ALIAS: { name: "FIRST" }, SECOND_ALIAS: { name: "SECOND" } },
              }),
              client,
              Effect.sync(() => {
                ranStack = true;
              }),
            ).pipe(Effect.result);

            expect(ranStack).toBe(false);
            expect(seen.map(({ url }) => url.pathname)).toEqual([
              "/api/v4/secrets/FIRST",
              "/api/v4/secrets/SECOND",
            ]);
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              const error = result.failure;
              expect(String(error)).toContain("SECOND_ALIAS");
              expect(String(error)).toContain(message);
              expect(String(error)).not.toContain("fixture-private-error");
              expect(String(error)).not.toContain(token);
              const cause = providerError(error);
              expect(cause).toBeInstanceOf(Infisical.InfisicalSecretReferenceError);
              expect(cause).toMatchObject({ reason });
            }
          }),
        );
      },
      { exclusive: true, retry: 0 },
    );
  }

  for (const [condition, reason, response] of [
    [
      "is rate limited",
      "RateLimited",
      () => Response.json({ message: "fixture-private-error" }, { status: 429 }),
    ],
    ["returns no credentials", "Unavailable", () => Response.json(null)],
    [
      "returns a nonstring token",
      "Unavailable",
      () => Response.json({ accessToken: 42, expiresIn: 100 }),
    ],
    [
      "returns an invalid expiry",
      "Unavailable",
      () => Response.json({ accessToken: "fixture-private-error", expiresIn: "never" }),
    ],
  ] as const) {
    it.effect(
      `stops before reading secrets when OIDC login ${condition}`,
      () => {
        const { client, seen } = requests(response);
        return withEnv(
          {
            INFISICAL_API_URL: selfHosted,
            INFISICAL_TOKEN: undefined,
            INFISICAL_IDENTITY_ID: "fixture-identity",
            INFISICAL_OIDC_TOKEN: "fixture-oidc-token",
          },
          Effect.gen(function* () {
            const error = yield* runStack(
              Infisical.SecretReferences({
                project: projectSlug,
                environment: "prod",
                references: { SERVICE_KEY: { name: "SERVICE_TOKEN" } },
              }),
              client,
            ).pipe(Effect.flip);
            expect(String(error)).toContain(`authenticate for project '${projectSlug}'`);
            expect(String(error)).not.toContain("fixture-private-error");
            expect(String(error)).not.toContain("fixture-oidc-token");
            expect(providerError(error)).toMatchObject({ reason });
            expect(seen.map(({ method, url }) => [method, url.pathname])).toEqual([
              ["POST", "/api/v1/auth/oidc-auth/login"],
            ]);
          }),
        );
      },
      { exclusive: true, retry: 0 },
    );
  }

  it.effect("accepts a valid Universal Auth token from a self-hosted endpoint", () => {
    const { client, seen } = requests(() =>
      Response.json({
        accessToken: token,
        expiresIn: 60,
        accessTokenMaxTTL: 60,
        tokenType: "Bearer",
      }),
    );
    return Effect.gen(function* () {
      const credentials = yield* Infisical.mintAccessToken({
        clientId: "fixture-client",
        clientSecret: "fixture-client-secret",
        apiBaseUrl: selfHosted,
      });
      expect(Redacted.value(credentials.token)).toBe(token);
      expect(credentials.apiBaseUrl).toBe(selfHosted);
      expect(seen.map(({ url }) => url.href)).toEqual([
        `${selfHosted}/api/v1/auth/universal-auth/login`,
      ]);
    }).pipe(Effect.provideService(HttpClient.HttpClient, client));
  });

  it.effect(
    "stops when a project slug lookup returns no ID",
    () => {
      const { client, seen } = requests(() => Response.json({ id: "   " }));
      return withCredentials(
        selfHosted,
        Effect.gen(function* () {
          const error = yield* runStack(
            Infisical.SecretReferences({
              project: projectSlug,
              environment: "prod",
              references: { SERVICE_KEY: { name: "SERVICE_TOKEN" } },
            }),
            client,
          ).pipe(Effect.flip);
          expect(String(error)).toContain(`could not resolve project '${projectSlug}'`);
          expect(providerError(error)).toMatchObject({ reason: "Unavailable" });
          expect(seen.map(({ url }) => url.pathname)).toEqual([
            `/api/v1/projects/slug/${projectSlug}`,
          ]);
        }),
      );
    },
    { exclusive: true, retry: 0 },
  );

  it.effect(
    "identifies a timed-out read by its config key",
    () =>
      withCredentials(
        selfHosted,
        Effect.gen(function* () {
          const started = yield* Latch.make();
          const client = HttpClient.make(() => started.open.pipe(Effect.andThen(Effect.never)));
          const fiber = yield* runStack(
            Infisical.SecretReferences({
              project: projectId,
              environment: "prod",
              references: { SERVICE_KEY: { name: "FIXTURE_SECRET_NAME" } },
            }),
            client,
          ).pipe(Effect.flip, Effect.forkChild);

          yield* started.await;
          yield* TestClock.adjust("30 seconds");
          const error = yield* Fiber.join(fiber);
          expect(String(error)).toContain("timed out");
          expect(String(error)).toContain("SERVICE_KEY");
          expect(String(error)).not.toContain("FIXTURE_SECRET_NAME");
          expect(providerError(error)).toMatchObject({ reason: "TimedOut" });
        }),
      ),
    { exclusive: true, retry: 0 },
  );

  it.effect("keeps auth discovery offline and skips an empty selection", () => {
    const { client, seen } = requests(({ pathname }) => {
      throw new Error(`Unexpected Infisical request: ${pathname}`);
    });
    return Effect.gen(function* () {
      yield* runStack(
        Infisical.SecretReferences(() => {
          throw new Error("auth discovery should leave the options unevaluated");
        }),
        client,
      ).pipe(Effect.provideService(SuppressMissingProviderConfig, true));
      yield* runStack(
        Infisical.SecretReferences({ project: projectSlug, environment: "prod", references: {} }),
        client,
      );
      expect(seen).toEqual([]);
    });
  });
});
