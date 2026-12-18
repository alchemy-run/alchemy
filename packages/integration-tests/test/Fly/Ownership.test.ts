import * as Fly from "@alchemy.run/fly";
import {
  createFlyAppName,
  createFlyResourceName,
  createFlyVolumeName,
  matchesAlchemyPhysicalName,
} from "@alchemy.run/fly/Metadata";
import { describe, expect, it } from "@alchemy.run/test";
import { Credentials } from "@distilled.cloud/fly-io";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AlchemyContext } from "alchemy/AlchemyContext";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { ResourceContext } from "alchemy/ResourceContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

const unitTags = ["unit", "provider:fly", "local"];

const withNameContext = (stackName: string, stage: string, id: string, instanceId: string) =>
  Layer.mergeAll(
    Layer.succeed(Stack, {
      name: stackName,
      stage,
      resources: {},
      bindings: {},
      actions: {},
    }),
    Layer.succeed(Stage, stage),
    Layer.succeed(ResourceContext, {
      logicalId: id,
      fqn: id,
      instanceId,
      type: "Fly.App",
    }),
  );

const dummyProviderDeps = Layer.mergeAll(
  Layer.succeed(Credentials, Effect.die("Offline diff must not resolve credentials")),
  FetchHttpClient.layer,
  Layer.succeed(Stack, {
    name: "demo",
    stage: "dev",
    resources: {},
    bindings: {},
    actions: {},
  }),
  Layer.succeed(Stage, "dev"),
);

const dummyServiceDeps = Layer.mergeAll(
  dummyProviderDeps,
  Layer.succeed(AlchemyContext, {
    dotAlchemy: "/tmp/alchemy-fly-unit-test",
    dev: false,
    adopt: false,
  }),
  NodeServices.layer,
);

// Plan.ts materializes resolved App refs to their attributes shape at diff time.
const resolvedAppRef = (appName: string): Fly.App => ({ appName }) as unknown as Fly.App;

describe("Fly metadata physical-name matching", () => {
  it.effect(
    "rejects plain English hyphenated and underscored names",
    () =>
      Effect.sync(() => {
        for (const name of [
          undefined,
          "",
          "my-database",
          "prod-frontend",
          "app-analytics",
          "my-app-production",
          "acme-web-prod-database",
          "my-app-staging-environment",
          "app-prod-v2-authentication",
          "prod-frontend-application-main",
          "my-production-web-application-running-in-virginia-region-online",
          "prod_primary_database",
          "my_volume_data",
          "my-app_mixed-abcdefghijklmnop",
          "a-b-c-analytics",
          "a_b_c_123456789012345678901234567890",
        ]) {
          expect(matchesAlchemyPhysicalName(name)).toBe(false);
        }
      }),
    { tags: unitTags },
  );

  it.effect(
    "accepts untruncated, truncated, scoped, and non-letter-prefixed Alchemy physical names",
    () =>
      Effect.gen(function* () {
        const instanceIds = [
          "0123456789abcdef0123456789abcdef",
          "fedcba9876543210fedcba9876543210",
          "00000000000000000000000000000000",
        ];
        const cases: Array<[string, string, string]> = [
          ["app", "dev", "Site"],
          ["my-stack", "staging", "PrimaryApi"],
          ["1stack", "prod", "Worker"],
          ["1", "345678901", "2"],
          ["@myorg/web", "dev", "Site"],
          ["@scope/api", "prod", "Gateway"],
          ["@a/b", "dev", "Site"],
          ["-myorg", "dev", "Site"],
          ["_myorg", "prod", "Database"],
          ["very-long-application-stack-name", "production-east", "CustomerGatewayService"],
          ["12345-long-digit-stack", "production-west-cluster", "VeryLongResourceIdentifier"],
          ["a--b", "c--d", "data/mount/path"],
        ];
        for (const instanceId of instanceIds) {
          for (const [stackName, stage, id] of cases) {
            const ctx = withNameContext(stackName, stage, id, instanceId);
            const appName = yield* createFlyAppName(id).pipe(Effect.provide(ctx));
            const resourceName = yield* createFlyResourceName(id).pipe(Effect.provide(ctx));
            const volumeName = yield* createFlyVolumeName(id).pipe(Effect.provide(ctx));
            expect(matchesAlchemyPhysicalName(appName)).toBe(true);
            expect(matchesAlchemyPhysicalName(resourceName)).toBe(true);
            expect(matchesAlchemyPhysicalName(volumeName)).toBe(true);
          }
        }
      }),
    { tags: unitTags },
  );
});

describe("Fly App, Certificate, and Service diff logic", () => {
  it.effect(
    "App diff keeps omitted-to-observed orgSlug in place, checks fields individually, and keeps deleteFirst safe",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Fly.App);
        const output: Fly.App["Attributes"] = {
          appId: "app-1",
          appName: "demo-site-dev-abcdefghijklmnop",
          internalNumericId: 1,
          network: "default",
          status: "deployed",
          orgSlug: "real-org",
          machineCount: 0,
          volumeCount: 0,
          url: "https://demo-site-dev-abcdefghijklmnop.fly.dev",
        };
        const runDiff = (
          news: Input<Fly.AppProps>,
          olds: Fly.AppProps,
          current: Fly.App["Attributes"] = output,
        ) =>
          provider.diff!({
            id: "Site",
            fqn: "Site",
            instanceId: "inst-1",
            olds,
            news,
            oldBindings: [],
            newBindings: [],
            output: current,
          });

        // Pinning orgSlug to the observed slug after omitting it must not replace.
        expect(yield* runDiff({ orgSlug: "real-org" }, {})).toBeUndefined();
        // Keeping "personal" or switching from "personal" to the real slug must not replace.
        expect(yield* runDiff({ orgSlug: "personal" }, { orgSlug: "personal" })).toBeUndefined();
        expect(yield* runDiff({ orgSlug: "real-org" }, { orgSlug: "personal" })).toBeUndefined();
        // Omitting network when Fly reports "default" must not replace.
        expect(yield* runDiff({}, {})).toBeUndefined();
        // Changing to a different org with an unpinned name creates before deleting.
        expect(yield* runDiff({ orgSlug: "other-org" }, {})).toEqual({
          action: "replace",
          deleteFirst: false,
        });
        // A non-"personal" slug matching olds.orgSlug must not mask a mismatch against output.orgSlug.
        expect(yield* runDiff({ orgSlug: "other-org" }, { orgSlug: "other-org" })).toEqual({
          action: "replace",
          deleteFirst: false,
        });
        // Changing to a different org with a pinned name deletes first.
        expect(
          yield* runDiff(
            { name: "pinned-site", orgSlug: "other-org" },
            { name: "pinned-site" },
            { ...output, appName: "pinned-site" },
          ),
        ).toEqual({
          action: "replace",
          deleteFirst: true,
        });
        // Clearing a custom network back to default replaces safely.
        expect(
          yield* runDiff({}, { network: "private" }, { ...output, network: "private" }),
        ).toEqual({
          action: "replace",
          deleteFirst: false,
        });
        // Unresolved non-immutable sibling does not trigger replace.
        const pendingFlag = Output.fromEffect(Effect.succeed(true));
        expect(yield* runDiff({ enableSubdomains: pendingFlag }, {})).toBeUndefined();
        // Unresolved sibling prop does not mask an immutable name replacement.
        const pendingNetwork = Output.fromEffect(Effect.succeed("pending-net"));
        expect(yield* runDiff({ name: "renamed-site", network: pendingNetwork }, {})).toEqual({
          action: "replace",
          deleteFirst: false,
        });
        // Unresolved immutable network on a pinned name plans deleteFirst replace.
        expect(
          yield* runDiff(
            { name: "pinned-site", network: pendingNetwork },
            { name: "pinned-site" },
            { ...output, appName: "pinned-site" },
          ),
        ).toEqual({
          action: "replace",
          deleteFirst: true,
        });
      }).pipe(Effect.provide(Fly.AppProvider()), Effect.provide(dummyProviderDeps)),
    { tags: unitTags },
  );

  it.effect(
    "Certificate diff checks immutable fields individually when sibling props are unresolved",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Fly.Certificate);
        const pendingApp = Fly.App("PendingCertApp");
        const pendingPem = Output.fromEffect(Effect.succeed("pending-pem"));
        const output: Fly.Certificate["Attributes"] = {
          appName: "my-app",
          hostname: "old.example.com",
          status: "active",
          configured: true,
          acmeRequested: false,
          dnsRequirements: undefined,
          validation: undefined,
          source: "custom",
        };
        const runDiff = (news: Input<Fly.CertificateProps>) =>
          provider.diff!({
            id: "Cert",
            fqn: "Cert",
            instanceId: "inst-1",
            olds: {
              app: resolvedAppRef("my-app"),
              hostname: "old.example.com",
              kind: "custom",
            },
            news,
            oldBindings: [],
            newBindings: [],
            output,
          });

        // Hostname change still plans replace even while fullchain and app are unresolved.
        expect(
          yield* runDiff({
            app: pendingApp,
            hostname: "new.example.com",
            kind: "custom",
            fullchain: pendingPem,
          }),
        ).toEqual({
          action: "replace",
          deleteFirst: false,
        });

        // Unchanged identity with unresolved PEM stays an in-place update.
        expect(
          yield* runDiff({
            app: resolvedAppRef("my-app"),
            hostname: "old.example.com",
            kind: "custom",
            fullchain: pendingPem,
          }),
        ).toBeUndefined();

        // Replacing parent App (`!isResolved(app)`) plans create-first replace.
        expect(
          yield* runDiff({
            app: pendingApp,
            hostname: "old.example.com",
            kind: "custom",
            fullchain: pendingPem,
          }),
        ).toEqual({
          action: "replace",
          deleteFirst: false,
        });

        // Kind change on the same hostname plans deleteFirst replace even while fullchain is unresolved.
        expect(
          yield* runDiff({
            app: resolvedAppRef("my-app"),
            hostname: "old.example.com",
            kind: "acme",
            fullchain: pendingPem,
          }),
        ).toEqual({
          action: "replace",
          deleteFirst: true,
        });

        // Unresolved hostname on an unchanged App plans deleteFirst replace to avoid collision on kind change.
        const pendingHostname = Output.fromEffect(Effect.succeed("old.example.com"));
        expect(
          yield* runDiff({
            app: resolvedAppRef("my-app"),
            hostname: pendingHostname,
            kind: "acme",
          }),
        ).toEqual({
          action: "replace",
          deleteFirst: true,
        });
      }).pipe(Effect.provide(Fly.CertificateProvider()), Effect.provide(dummyProviderDeps)),
    { tags: unitTags },
  );

  it.effect(
    "Service diff checks immutable fields individually and validates context blue/green settings",
    () =>
      Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Fly.Service);
        const pendingApp = Fly.App("PendingSvcApp");
        const pendingUrl = Output.fromEffect(Effect.succeed("https://pending.fly.dev"));
        const baseOutput: Fly.Service["Attributes"] = {
          appName: "demo-svc-dev-abcdefghijklmnop",
          ownsApp: true,
          network: undefined,
          secrets: undefined,
          secretsVersion: undefined,
          orgSlug: "real-org",
          url: "https://demo-svc-dev-abcdefghijklmnop.fly.dev",
          privateUrl: "http://demo-svc-dev-abcdefghijklmnop.flycast:7780",
          endpoints: [],
          rolloutPending: false,
          machineId: "m-1",
          machineIds: ["m-1"],
          name: "svc-1",
          baseName: "svc-1",
          region: "iad",
          regions: ["iad"],
          state: "started",
          imageRef: undefined,
          count: 1,
          mounts: [],
          replicas: [],
          code: { hash: "abc" },
        };

        // Owned-App network change replaces even with unresolved env; unpinned name is create-first.
        expect(
          yield* provider.diff!({
            id: "Api",
            fqn: "Api",
            instanceId: "inst-1",
            olds: { main: "./api.ts" },
            news: {
              main: "./api.ts",
              network: "isolated",
              env: { PEER_URL: pendingUrl },
            },
            oldBindings: [],
            newBindings: [],
            output: baseOutput,
          }),
        ).toEqual({ action: "replace", deleteFirst: false });

        // Pinned owned-App name with network change deletes first.
        expect(
          yield* provider.diff!({
            id: "Api",
            fqn: "Api",
            instanceId: "inst-1",
            olds: { main: "./api.ts", name: "pinned-api" },
            news: {
              main: "./api.ts",
              name: "pinned-api",
              network: "isolated",
              env: { PEER_URL: pendingUrl },
            },
            oldBindings: [],
            newBindings: [],
            output: { ...baseOutput, appName: "pinned-api" },
          }),
        ).toEqual({ action: "replace", deleteFirst: true });

        // Shared-App rename replaces create-first even while `app` and `env` are unresolved.
        expect(
          yield* provider.diff!({
            id: "Api",
            fqn: "Api",
            instanceId: "inst-1",
            olds: { app: resolvedAppRef("shared-site"), main: "./api.ts", name: "old-svc" },
            news: {
              app: pendingApp,
              main: "./api.ts",
              name: "new-svc",
              env: { PEER_URL: pendingUrl },
            },
            oldBindings: [],
            newBindings: [],
            output: { ...baseOutput, appName: "shared-site", ownsApp: false, baseName: "old-svc" },
          }),
        ).toEqual({ action: "replace", deleteFirst: false });

        // Context-mode Services validate blue/green deployment settings at diff time.
        const invalid = yield* provider.diff!({
          id: "CtxApi",
          fqn: "CtxApi",
          instanceId: "inst-1",
          olds: { context: "./ctx" },
          news: {
            context: "./ctx",
            deploy: { strategy: "bluegreen" },
            services: [{ protocol: "tcp", internalPort: 80, ports: [{ port: 80 }] }],
          },
          oldBindings: [],
          newBindings: [],
          output: undefined,
        }).pipe(Effect.flip);
        expect(invalid._tag).toBe("Fly.InvalidDeployment");
      }).pipe(Effect.provide(Fly.ServiceProvider()), Effect.provide(dummyServiceDeps)),
    { tags: unitTags },
  );
});
