import * as Cloudflare from "@alchemy.run/cloudflare";
import { Gateway, GatewayProvider, GatewayProviderProvider } from "@alchemy.run/cloudflare/AI";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { Secret, SecretProviderLive, Store } from "@alchemy.run/cloudflare/SecretsStore";
import { describe, expect, test } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials, apiTokenCredentials } from "@distilled.cloud/cloudflare/Credentials";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { InMemoryService, State, type CreatedResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const tags = [
  "unit",
  "provider:cloudflare",
  "provider:cloudflare:ai",
  "provider:cloudflare:secretsstore",
  "local",
];

const ACCOUNT_ID = "acct-unit-test";
const STORE_ID = "store-unit-test";

const testCloudflareDeps = Layer.mergeAll(
  Layer.succeed(
    CloudflareEnvironment,
    Effect.succeed({
      type: "apiToken" as const,
      apiToken: Redacted.make("test-token"),
      accountId: ACCOUNT_ID,
      source: { type: "env" as const },
    }),
  ),
  Layer.succeed(
    Credentials,
    Effect.succeed(apiTokenCredentials({ apiToken: Redacted.make("test-token") })),
  ),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("diff unit tests must not issue HTTP requests")),
  ),
);

const testStackDeps = Layer.mergeAll(
  testCloudflareDeps,
  Layer.succeed(Stack.Stack, { name: "test-stack" } as Stack.StackSpec),
  Layer.succeed(Stage, "test-stage"),
);

// Minimal in-memory Store + Gateway providers that mirror the real resources'
// `stables` and replacement semantics so `Plan` exercises the real `Secret`
// and `GatewayProvider` `diff` handlers with zero network calls.
const stubStoreProvider = Provider.succeed(Store, {
  stables: ["storeId", "accountId"],
  diff: () => Effect.succeed(undefined),
  reconcile: () =>
    Effect.succeed({
      storeId: STORE_ID,
      storeName: "default_secrets_store",
      accountId: ACCOUNT_ID,
    }),
  delete: () => Effect.void,
});

const stubGatewayProvider = Provider.succeed(Gateway, {
  stables: ["gatewayId", "accountId"],
  diff: ({ news, output }) => {
    const nextId = "id" in news ? news.id : undefined;
    return Effect.succeed(
      output && nextId !== output.gatewayId ? ({ action: "replace" } as const) : undefined,
    );
  },
  reconcile: ({ news }) =>
    Effect.succeed({
      gatewayId: news.id ?? "gw-v1",
      accountId: ACCOUNT_ID,
      storeId: news.storeId ?? STORE_ID,
      authentication: false,
      collectLogs: true,
      cacheInvalidateOnUpdate: true,
      cacheTtl: null,
      rateLimitingInterval: null,
      rateLimitingLimit: null,
      rateLimitingTechnique: "fixed" as const,
      dlp: undefined,
      isDefault: false,
      logManagement: 0,
      logManagementStrategy: "STOP_INSERTING" as const,
      logpush: false,
      logpushPublicKey: undefined,
      otel: undefined,
      stripe: undefined,
      spendLimits: undefined,
      workersAiBillingMode: undefined,
      zdr: false,
      createdAt: "2026-01-01T00:00:00Z",
      modifiedAt: "2026-01-01T00:00:00Z",
    }),
  delete: () => Effect.void,
});

const freshState = Layer.effect(
  State,
  Effect.sync(() => InMemoryService({})),
);

const stubProviders = Layer.mergeAll(
  stubStoreProvider,
  stubGatewayProvider,
  SecretProviderLive(),
  GatewayProviderProvider(),
).pipe(Layer.provideMerge(testCloudflareDeps));

const { test: planTest } = Test.make({
  providers: stubProviders,
  state: freshState,
});

describe("SecretsStore.Secret and AI.GatewayProvider diff with unresolved identity inputs", () => {
  test.effect(
    "SecretProviderLive.diff plans replace when store or name is unresolved on an existing secret",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Secret);
        const existing = {
          secretId: "sec-old",
          secretName: "gw-v1_openai_default",
          storeId: STORE_ID,
          accountId: ACCOUNT_ID,
          status: "active" as const,
          scopes: ["ai_gateway"],
          comment: undefined,
        };
        const store = { storeId: STORE_ID, accountId: ACCOUNT_ID };
        const unresolvedGatewayId = Output.fromEffect(Effect.succeed("gw-v2"));
        const unresolvedStore = Output.fromEffect(Effect.succeed(store));
        const unresolvedValue = Output.fromEffect(Effect.succeed(Redacted.make("sk-new")));

        // ProviderKey derives `name` from `Output.interpolate`${gateway.gatewayId}_...``;
        // when the gateway replaces, `name` is unresolved and Secret must replace.
        const nameUnresolved = yield* provider.diff!({
          id: "Secret",
          fqn: "Key/Secret",
          instanceId: "inst-secret",
          olds: {
            store,
            name: "gw-v1_openai_default",
            value: Redacted.make("sk-v1"),
            scopes: ["ai_gateway"],
          },
          news: {
            store,
            name: Output.interpolate`${unresolvedGatewayId}_openai_default`,
            value: Redacted.make("sk-v1"),
            scopes: ["ai_gateway"],
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(nameUnresolved).toEqual({ action: "replace" });

        // Unresolved store on an existing secret must also replace.
        const storeUnresolved = yield* provider.diff!({
          id: "Secret",
          fqn: "Key/Secret",
          instanceId: "inst-secret",
          olds: { store, name: "gw-v1_openai_default", value: Redacted.make("sk-v1") },
          news: {
            store: unresolvedStore,
            name: "gw-v1_openai_default",
            value: Redacted.make("sk-v1"),
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(storeUnresolved).toEqual({ action: "replace" });

        // Explicit resolved rename must still replace even when `value` is unresolved.
        const renameWithUnresolvedValue = yield* provider.diff!({
          id: "Secret",
          fqn: "Key/Secret",
          instanceId: "inst-secret",
          olds: { store, name: "gw-v1_openai_default", value: Redacted.make("sk-v1") },
          news: {
            store,
            name: "gw-v2_openai_default",
            value: unresolvedValue,
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(renameWithUnresolvedValue).toEqual({ action: "replace" });

        // Value rotation with resolved unchanged identity remains an in-place update.
        const valueRotation = yield* provider.diff!({
          id: "Secret",
          fqn: "Key/Secret",
          instanceId: "inst-secret",
          olds: { store, name: "gw-v1_openai_default", value: Redacted.make("sk-v1") },
          news: { store, name: "gw-v1_openai_default", value: Redacted.make("sk-v2") },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(valueRotation).toEqual({ action: "update" });
      }).pipe(Effect.provide(SecretProviderLive().pipe(Layer.provideMerge(testStackDeps)))),
    { tags },
  );

  test.effect(
    "GatewayProviderProvider.diff plans delete-first replace when gatewayId or secretId is unresolved",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider.findProvider(GatewayProvider);
        const existing = {
          providerConfigId: "cfg-old",
          accountId: ACCOUNT_ID,
          gatewayId: "gw-v1",
          alias: "default",
          providerSlug: "openai",
          secretId: "sec-old",
          secretPreview: "sk-***",
          defaultConfig: true,
          rateLimit: undefined,
          rateLimitPeriod: 60,
          modifiedAt: "2026-01-01T00:00:00Z",
        };
        const unresolvedGatewayId = Output.fromEffect(Effect.succeed("gw-v2"));
        const unresolvedSecretId = Output.fromEffect(Effect.succeed("sec-new"));

        const gatewayUnresolved = yield* provider.diff!({
          id: "Provider",
          fqn: "Key/Provider",
          instanceId: "inst-provider",
          olds: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-old",
            defaultConfig: true,
          },
          news: {
            gatewayId: unresolvedGatewayId,
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-old",
            defaultConfig: true,
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(gatewayUnresolved).toEqual({ action: "replace", deleteFirst: true });

        const secretUnresolved = yield* provider.diff!({
          id: "Provider",
          fqn: "Key/Provider",
          instanceId: "inst-provider",
          olds: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-old",
            defaultConfig: true,
          },
          news: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: unresolvedSecretId,
            defaultConfig: true,
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(secretUnresolved).toEqual({ action: "replace", deleteFirst: true });

        // Unchanged resolved gatewayId + secretId (e.g. secret value rotation where
        // `secretId` stays stable) does not replace the provider config.
        const unchanged = yield* provider.diff!({
          id: "Provider",
          fqn: "Key/Provider",
          instanceId: "inst-provider",
          olds: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-old",
            defaultConfig: true,
          },
          news: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-old",
            defaultConfig: true,
          },
          output: existing,
          oldBindings: [],
          newBindings: [],
        });
        expect(unchanged).toBeUndefined();
      }).pipe(Effect.provide(GatewayProviderProvider().pipe(Layer.provideMerge(testStackDeps)))),
    { tags },
  );

  planTest.provider(
    "ProviderKey plan cascades replacement when parent AI.Gateway id changes, while keeping value rotation in-place",
    (stack) =>
      Effect.gen(function* () {
        const state = yield* yield* State;
        const storeState: CreatedResourceState = {
          status: "created",
          fqn: "TestStore",
          logicalId: "TestStore",
          instanceId: "inst-store",
          resourceType: Store.Type,
          props: {},
          attr: {
            storeId: STORE_ID,
            storeName: "default_secrets_store",
            accountId: ACCOUNT_ID,
          },
          bindings: [],
          providerVersion: 0,
          downstream: ["TestGateway", "TestKey/Secret"],
          namespace: undefined,
        };
        const gatewayState: CreatedResourceState = {
          status: "created",
          fqn: "TestGateway",
          logicalId: "TestGateway",
          instanceId: "inst-gw",
          resourceType: Gateway.Type,
          props: { id: "gw-v1", storeId: STORE_ID },
          attr: {
            gatewayId: "gw-v1",
            accountId: ACCOUNT_ID,
            storeId: STORE_ID,
            authentication: false,
            collectLogs: true,
            cacheInvalidateOnUpdate: true,
            cacheTtl: null,
            rateLimitingInterval: null,
            rateLimitingLimit: null,
            rateLimitingTechnique: "fixed",
            dlp: undefined,
            isDefault: false,
            logManagement: 0,
            logManagementStrategy: "STOP_INSERTING",
            logpush: false,
            logpushPublicKey: undefined,
            otel: undefined,
            stripe: undefined,
            spendLimits: undefined,
            workersAiBillingMode: undefined,
            zdr: false,
            createdAt: "2026-01-01T00:00:00Z",
            modifiedAt: "2026-01-01T00:00:00Z",
          },
          bindings: [],
          providerVersion: 0,
          downstream: ["TestKey/Secret", "TestKey/Provider"],
          namespace: undefined,
        };
        const secretState: CreatedResourceState = {
          status: "created",
          fqn: "TestKey/Secret",
          logicalId: "Secret",
          instanceId: "inst-sec",
          resourceType: Secret.Type,
          props: {
            store: storeState.attr,
            name: "gw-v1_openai_default",
            value: Redacted.make("sk-v1"),
            scopes: ["ai_gateway"],
          },
          attr: {
            secretId: "sec-v1",
            secretName: "gw-v1_openai_default",
            storeId: STORE_ID,
            accountId: ACCOUNT_ID,
            status: "active",
            scopes: ["ai_gateway"],
            comment: undefined,
          },
          bindings: [],
          providerVersion: 0,
          downstream: ["TestKey/Provider"],
          namespace: { Id: "TestKey" },
        };
        const providerState: CreatedResourceState = {
          status: "created",
          fqn: "TestKey/Provider",
          logicalId: "Provider",
          instanceId: "inst-prov",
          resourceType: GatewayProvider.Type,
          props: {
            gatewayId: "gw-v1",
            providerSlug: "openai",
            alias: "default",
            secretId: "sec-v1",
            defaultConfig: true,
          },
          attr: {
            providerConfigId: "cfg-v1",
            accountId: ACCOUNT_ID,
            gatewayId: "gw-v1",
            alias: "default",
            providerSlug: "openai",
            secretId: "sec-v1",
            secretPreview: "sk-***",
            defaultConfig: true,
            rateLimit: undefined,
            rateLimitPeriod: 60,
            modifiedAt: "2026-01-01T00:00:00Z",
          },
          bindings: [],
          providerVersion: 0,
          downstream: [],
          namespace: { Id: "TestKey" },
        };

        for (const row of [storeState, gatewayState, secretState, providerState]) {
          yield* state.set({ stack: stack.name, stage: stack.stage, fqn: row.fqn, value: row });
        }

        const program = (gatewayId: string, value: string) =>
          Effect.gen(function* () {
            const store = yield* Cloudflare.SecretsStore.Store("TestStore");
            const gateway = yield* Cloudflare.AI.Gateway("TestGateway", {
              id: gatewayId,
              storeId: store.storeId,
            });
            return yield* Cloudflare.AI.ProviderKey("TestKey", {
              store,
              gatewayId: gateway.gatewayId,
              providerSlug: "openai",
              value: Redacted.make(value),
              defaultConfig: true,
            });
          });

        // Rotating the secret value on the same gateway updates Secret in place
        // and leaves GatewayProvider untouched (`secretId` stays stable).
        const rotatePlan = yield* stack.plan(program("gw-v1", "sk-v2"));
        expect(rotatePlan.resources.TestGateway!.action).toEqual("noop");
        expect(rotatePlan.resources["TestKey/Secret"]!.action).toEqual("update");
        expect(rotatePlan.resources["TestKey/Provider"]!.action).toEqual("noop");

        // Replacing the gateway forces replacement of both Secret and GatewayProvider
        // even though `gateway.gatewayId` and `secret.secretId` are unresolved at plan time.
        const replacePlan = yield* stack.plan(program("gw-v2", "sk-v1"));
        expect(replacePlan.resources.TestGateway!.action).toEqual("replace");
        expect(replacePlan.resources["TestKey/Secret"]!.action).toEqual("replace");
        const providerNode = replacePlan.resources["TestKey/Provider"]!;
        expect(providerNode.action).toEqual("replace");
        if (providerNode.action === "replace") {
          expect(providerNode.deleteFirst).toBe(true);
        }

        for (const row of [storeState, gatewayState, secretState, providerState]) {
          yield* state.delete({ stack: stack.name, stage: stack.stage, fqn: row.fqn });
        }
      }),
    { tags },
  );
});
