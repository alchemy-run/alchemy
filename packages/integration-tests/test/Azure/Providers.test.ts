import * as Azure from "@alchemy.run/azure";
import { expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as resources from "@distilled.cloud/azure/resources";
import * as Graph from "@distilled.cloud/microsoft-graph/Credentials";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Interaction from "alchemy/Interaction";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { applicationGone, getApplication } from "./Entra/graph.ts";

const SUBSCRIPTION_ID = "00000000-0000-0000-0000-000000000001";
const TENANT_ID = "00000000-0000-0000-0000-000000000002";
/** Never created: every write under it is refused anyway. */
const ALCHEMY_HOME = "/nonexistent/azure-injected-credentials/.alchemy";

class WriteRefused extends Data.TaggedError("WriteRefused")<{ readonly path: string }> {}

/**
 * A file system that records and refuses every write, like a CI runner with a
 * read-only home: the profile path's migration lock under `~/.alchemy/lock/`
 * fails on it.
 */
const readOnlyFileSystem = (writes: string[]) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const refuse = (path: string) => {
        writes.push(path);
        return Effect.die(new WriteRefused({ path }));
      };
      return {
        ...fs,
        writeFile: (path: string) => refuse(path),
        writeFileString: (path: string) => refuse(path),
        makeDirectory: (path: string) => refuse(path),
        open: (path: string) => refuse(path),
        rename: (_from: string, to: string) => refuse(to),
        remove: (path: string) => refuse(path),
      } as FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(NodeServices.layer));

const context = (writes: string[]) =>
  Layer.mergeAll(
    AuthProvidersLive,
    Layer.succeed(Stage, "test"),
    Layer.succeed(Stack, {
      name: "test",
      stage: "test",
      resources: {},
      bindings: {},
      actions: {},
    }),
    Layer.succeed(AlchemyContext, { dev: false, adopt: false, dotAlchemy: ".alchemy" }),
    Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        ALCHEMY_HOME,
        ALCHEMY_PROFILE: "azure-injected-credentials-missing",
      }),
    ),
    Layer.sync(ArtifactStore, createArtifactStore),
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
  ).pipe(
    // `Layer.merge`'s second layer wins: every service sees the read-only one.
    Layer.provideMerge(Layer.merge(NodeServices.layer, readOnlyFileSystem(writes))),
  );

it.live(
  "Azure providers use provided credentials without reading the profile or writing files",
  () => {
    const writes: string[] = [];
    return Effect.gen(function* () {
      const providers = yield* Layer.build(
        Azure.providers().pipe(
          Layer.provide(
            Azure.fromStaticToken({
              bearerToken: Redacted.make("injected-token"),
              subscriptionId: SUBSCRIPTION_ID,
              tenantId: TENANT_ID,
            }),
          ),
          Layer.provideMerge(Azure.location("westeurope")),
        ),
      );

      const environment = yield* Context.get(providers, Azure.AzureEnvironment);
      expect(environment).toEqual({
        subscriptionId: SUBSCRIPTION_ID,
        tenantId: TENANT_ID,
        location: "westeurope",
      });

      const credentials = yield* Context.get(providers, Azure.Credentials);
      expect(credentials.subscriptionId).toBe(SUBSCRIPTION_ID);
      const armToken = yield* credentials.token("https://management.azure.com/.default");
      expect(Redacted.value(armToken)).toBe("injected-token");

      // `Azure.Entra` runs under the same identity.
      const graph = yield* Context.get(providers, Graph.Credentials);
      expect(Redacted.value(graph.bearerToken)).toBe("injected-token");

      expect(writes).toEqual([]);
    }).pipe(Effect.provide(context(writes)), Effect.provide(Interaction.layerNonInteractive()));
  },
  { tags: ["unit", "provider:azure", "local"] },
);

it.live(
  "Azure providers without provided credentials go through the profile",
  () => {
    const writes: string[] = [];
    return Effect.gen(function* () {
      const providers = yield* Layer.build(Azure.providers());
      return yield* Context.get(providers, Azure.AzureEnvironment);
    }).pipe(
      Effect.scoped,
      Effect.sandbox,
      Effect.result,
      Effect.map((result) => {
        // The profile path writes under the Alchemy home, which a read-only
        // CI runner refuses (#4462).
        expect(Result.isFailure(result)).toBe(true);
        expect(writes.length).toBeGreaterThan(0);
        expect(writes.every((path) => path.startsWith(ALCHEMY_HOME))).toBe(true);
      }),
      Effect.provide(context(writes)),
      Effect.provide(Interaction.layerNonInteractive()),
    );
  },
  { tags: ["unit", "provider:azure", "local"] },
);

/**
 * The testing profile's service principal, handed to `Azure.providers()` as
 * caller-provided `Credentials`: every ARM and Graph call of the stack below
 * runs on them, not on the providers' own profile resolution.
 */
const providedCredentials = Layer.unwrap(
  Effect.gen(function* () {
    const sp = yield* yield* Azure.resolveAzureCredentials;
    return Azure.fromClientSecret({
      tenantId: sp.tenantId,
      clientId: sp.clientId,
      clientSecret: sp.clientSecret,
      subscriptionId: sp.subscriptionId,
    });
  }),
).pipe(
  Layer.provide(Layer.mergeAll(Azure.AzureAuth, ProfileStoreLive, CredentialsStoreLive)),
  Layer.orDie,
);

const live = Test.make({
  providers: Azure.providers().pipe(Layer.provide(providedCredentials)),
});

live.test.provider(
  "deploys ARM and Entra resources with provided credentials",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, app } = yield* stack.deploy(
        Effect.gen(function* () {
          const group = yield* Azure.Resources.ResourceGroup("Group", { location: "eastus" });
          const app = yield* Azure.Entra.Application("App", {});
          return { group, app };
        }),
      );

      const { subscriptionId } = yield* Azure.AzureEnvironment.current;
      const observed = yield* resources.GetResourceGroup({
        subscriptionId,
        resourceGroupName: group.resourceGroupName,
      });
      expect(observed.properties?.provisioningState).toEqual("Succeeded");
      expect((yield* getApplication(app.objectId)).appId).toEqual(app.appId);

      yield* stack.destroy();

      const groupStatus = yield* resources
        .GetResourceGroup({ subscriptionId, resourceGroupName: group.resourceGroupName })
        .pipe(
          Effect.as("found" as const),
          Effect.catchTag("ResourceGroupNotFound", () => Effect.succeed("gone" as const)),
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (status) => status === "gone",
            times: 12,
          }),
        );
      expect(groupStatus).toEqual("gone");
      expect(yield* applicationGone(app.objectId)).toEqual("gone");
    }),
  { tags: ["provider:azure", "live"], timeout: 300_000 },
);
