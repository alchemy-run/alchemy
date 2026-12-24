import { Providers } from "@alchemy.run/azure";
import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import { describe, expect, test } from "@alchemy.run/test";
import { Credentials } from "@distilled.cloud/azure";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { State } from "alchemy/State";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientRequest } from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** The binding with an identity that gets `token` and an Azure that answers `answer`. */
const bound = (sent: HttpClientRequest[], scopes: string[], answer: () => Response) =>
  Layer.merge(
    RuntimeContext.phantom,
    CognitiveServices.OpenAICreateResponseHttp.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            Credentials,
            Effect.succeed({
              token: (scope: string) =>
                Effect.sync(() => {
                  scopes.push(scope);
                  return Redacted.make("entra-token");
                }),
              subscriptionId: "",
              apiBaseUrl: "https://management.azure.com",
            } as unknown as Effect.Success<Credentials["Service"]>),
          ),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                sent.push(request);
                return HttpClientResponse.fromWeb(request, answer());
              }),
            ),
          ),
        ),
      ),
    ),
  );

const json = (request: HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? JSON.parse(new TextDecoder().decode(request.body.body))
    : undefined;

const account = (customSubDomainName: string | undefined) => ({
  accountId: "/subscriptions/s/resourceGroups/g/providers/Microsoft.CognitiveServices/accounts/a",
  customSubDomainName,
});

describe(
  "CognitiveServices.OpenAICreateResponse",
  { tags: ["unit", "provider:azure:cognitiveservices"] },
  () => {
    test.effect("names the deployment and sends an Entra token to the account's host", () => {
      const sent: HttpClientRequest[] = [];
      const scopes: string[] = [];
      return Effect.gen(function* () {
        const respond = yield* CognitiveServices.OpenAICreateResponse(account("Acme"), {
          deploymentName: "chat",
        });
        yield* respond({
          body: JSON.stringify({ model: "gpt-6.1-sol", stream: true, input: "hi" }),
          headers: { Authorization: "Bearer caller", "api-key": "caller-key", "X-Trace": "1" },
          path: "responses/compact",
        });
        const [request] = sent;
        expect(request!.url).toBe("https://acme.openai.azure.com/openai/v1/responses/compact");
        expect(request!.method).toBe("POST");
        expect(json(request!)).toEqual({ model: "chat", stream: true, input: "hi" });
        expect(request!.headers.authorization).toBe("Bearer entra-token");
        expect(request!.headers["api-key"]).toBeUndefined();
        expect(request!.headers["x-trace"]).toBe("1");
        expect(scopes).toEqual(["https://cognitiveservices.azure.com/.default"]);
      }).pipe(Effect.provide(bound(sent, scopes, () => new Response("{}"))));
    });

    test.effect("returns an error status with its body, not a failure", () => {
      const refusal = '{"error":{"code":"rate_limit_exceeded"}}';
      return Effect.gen(function* () {
        const respond = yield* CognitiveServices.OpenAICreateResponse(account("acme"), {
          deploymentName: "chat",
        });
        const response = yield* respond({ body: "{}" });
        expect(response.status).toBe(429);
        expect(yield* response.text).toBe(refusal);
      }).pipe(Effect.provide(bound([], [], () => new Response(refusal, { status: 429 }))));
    });

    test.effect("each account gets a role of its own", () => {
      const resources: Record<string, ResourceLike> = {};
      const stack = { name: "test", stage: "test", resources, bindings: {}, actions: {} };
      const shared = (name: string) => ({ ...account(name), accountId: `/accounts/${name}` });
      return Effect.gen(function* () {
        const chat = { deploymentName: "chat" };
        yield* CognitiveServices.OpenAICreateResponse(shared("One"), chat);
        yield* CognitiveServices.OpenAICreateResponse(shared("Two"), chat);
        yield* CognitiveServices.OpenAICreateResponse(shared("one"), chat);
        const assignments = () =>
          Object.values(resources).filter(
            ({ Type }) => Type === "Azure.Authorization.RoleAssignment",
          );
        const scopes = assignments().map(({ Props }) => Props.scope);
        expect(scopes).toEqual(["/accounts/One", "/accounts/Two"]);

        const deferred = (name: string, id: string) => ({
          ...account(name),
          accountId: Output.named(Output.literal(id), name),
        });
        yield* CognitiveServices.OpenAICreateResponse(deferred("Profile", "/accounts/3"), chat);
        yield* CognitiveServices.OpenAICreateResponse(deferred("profile", "/accounts/4"), chat);
        expect(assignments()).toHaveLength(4);
        // These read the same, and are told apart by what they name.
        const selected = Output.named(Output.literal("blue"), "prod");
        for (const accountId of [
          Output.interpolate`/accounts/${selected}`,
          Output.interpolate`/accounts/${"prod"}`,
        ])
          yield* CognitiveServices.OpenAICreateResponse({ ...account("x"), accountId }, chat);
        yield* CognitiveServices.OpenAICreateResponse(deferred("/accounts/one", "/a/5"), chat);
        const named = yield* Effect.forEach(assignments().slice(4), ({ Props }) =>
          Output.evaluate(Props.scope, {}),
        );
        expect(named).toEqual(["/accounts/blue", "/accounts/prod", "/a/5"]);
        // Two calls give one text: what the function captured is not in it.
        const under = (name: string) =>
          Output.map(Output.named(Output.literal("/accounts/"), "Base"), (base) => base + name);
        for (const accountId of [Output.fromEffect(Effect.succeed("/accounts/5")), under("6")]) {
          const unnamed = CognitiveServices.OpenAICreateResponse(
            { ...account("x"), accountId },
            chat,
          );
          expect(String(yield* Effect.flip(Effect.sandbox(unnamed)))).toContain("Output.named");
        }
        expect(assignments()).toHaveLength(7);
        // Declared accounts whose logical IDs differ in punctuation alone.
        const declared = yield* Effect.forEach(["East-AI", "EastAI"], (id) =>
          CognitiveServices.Account(id, { resourceGroup: "group", kind: "OpenAI" }),
        );
        for (const one of [...declared, ...declared])
          yield* CognitiveServices.OpenAICreateResponse(one, chat);
        const owners = assignments().slice(7);
        expect(owners.map(({ Props }) => Output.ownerOf(Props.scope))).toEqual(
          declared.map(({ accountId }) => Output.ownerOf(accountId)),
        );
        expect(new Set(owners.map(({ LogicalId }) => LogicalId)).size).toBe(2);
      }).pipe(
        Effect.provideService(RuntimeContext, {
          Type: "Fly.Service",
          id: "Host",
          env: {},
          get: () => Effect.succeed(undefined),
          set: (id) => Effect.succeed(id),
        }),
        Binding.withHost({ Type: "Fly.Service", LogicalId: "Host", FQN: "Host" } as ResourceLike),
        Effect.provide(bound([], [], () => new Response("{}"))),
        Effect.provideService(Stack, stack as never),
        Effect.provideService(State, undefined as never),
        Effect.provideService(Providers, undefined as never),
      );
    });

    test.effect("two deployments on one host keep their own names", () => {
      const sent: HttpClientRequest[] = [];
      const env: Record<string, Output.Output<unknown>> = {};
      const computed = (name: string) => Output.fromEffect(Effect.succeed(name));
      return Effect.gen(function* () {
        const unnamed = CognitiveServices.OpenAICreateResponse(account("acme"), {
          deploymentName: computed("chat"),
        });
        expect(String(yield* Effect.flip(Effect.sandbox(unnamed)))).toContain("Output.named");
        const respond = (name: string) =>
          CognitiveServices.OpenAICreateResponse(account("acme"), {
            deploymentName: Output.named(computed(name), name),
          });
        const chat = yield* respond("chat");
        const mini = yield* respond("mini");
        yield* chat({ body: "{}" });
        yield* mini({ body: "{}" });
        expect(sent.map(json)).toEqual([{ model: "chat" }, { model: "mini" }]);
        const selected = Output.named(Output.literal("blue"), "prod");
        const under = (color: typeof selected | string) =>
          CognitiveServices.OpenAICreateResponse(account("acme"), {
            deploymentName: Output.interpolate`chat-${color}`,
          });
        yield* (yield* under(selected))({ body: "{}" });
        expect(json(sent.at(-1)!)).toEqual({ model: "chat-blue" });
        expect(String(yield* Effect.flip(Effect.sandbox(under("prod"))))).toContain("Output.named");
        // Two deployments with one logical ID, each in a namespace of its own.
        const declared = (region: string) =>
          CognitiveServices.OpenAICreateResponse(
            account("acme"),
            Output.of({
              Type: "Azure.CognitiveServices.Deployment",
              LogicalId: "Chat",
              FQN: `${region}/Chat`,
            } as ResourceLike) as unknown as CognitiveServices.Deployment,
          );
        yield* declared("East");
        yield* declared("East");
        expect(String(yield* Effect.flip(Effect.sandbox(declared("West"))))).toContain(
          "Output.named",
        );
      }).pipe(
        Effect.provide(bound(sent, [], () => new Response("{}"))),
        Effect.provideService(RuntimeContext, {
          Type: "Fly.Service",
          id: "Host",
          env,
          get: <T>(key: string) => Effect.orDie(Output.evaluate(env[key]!, {})) as Effect.Effect<T>,
          set: (key, output) =>
            Effect.sync(() => {
              env[key] = output;
              return key;
            }),
        }),
      );
    });

    test.effect("reads a deployment name from configuration", () => {
      const sent: HttpClientRequest[] = [];
      const deployment = { deploymentName: Config.NonEmptyString("DEPLOYMENT") };
      return Effect.gen(function* () {
        const respond = yield* CognitiveServices.OpenAICreateResponse(account("acme"), deployment);
        yield* respond({ body: "{}" });
        expect(json(sent[0]!)).toEqual({ model: "chat" });
        const missing = CognitiveServices.OpenAICreateResponse(account("acme"), {
          deploymentName: Config.NonEmptyString("OTHER"),
        });
        expect(yield* Effect.flip(missing)).toMatchObject({ _tag: "ConfigError" });
      }).pipe(
        Effect.provide(bound(sent, [], () => new Response("{}"))),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DEPLOYMENT: "chat" }))),
      );
    });

    for (const [name, subdomain, deployment] of [
      ["an account without a custom subdomain", undefined, "chat"],
      ["a subdomain that is not a host label", "evil.example/", "chat"],
      ["an empty deployment name", "acme", " "],
    ] as const) {
      test.effect(`refuses ${name} without sending or asking for a token`, () => {
        const sent: HttpClientRequest[] = [];
        const scopes: string[] = [];
        return Effect.gen(function* () {
          const respond = yield* CognitiveServices.OpenAICreateResponse(account(subdomain), {
            deploymentName: deployment,
          });
          const error = yield* Effect.flip(respond({ body: "{}" }));
          expect(error.reason).toBe("configuration");
          expect(sent).toHaveLength(0);
          expect(scopes).toHaveLength(0);
        }).pipe(Effect.provide(bound(sent, scopes, () => new Response("{}"))));
      });
    }

    test.effect("refuses a body that is not a JSON object", () =>
      Effect.gen(function* () {
        const respond = yield* CognitiveServices.OpenAICreateResponse(account("acme"), {
          deploymentName: "chat",
        });
        expect((yield* Effect.flip(respond({ body: "[1]" }))).reason).toBe("request");
      }).pipe(Effect.provide(bound([], [], () => new Response("{}")))),
    );
  },
);
