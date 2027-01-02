import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import * as s3 from "@distilled.cloud/aws/s3";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Alchemy from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { State, type ResourceState } from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { v4 as uuidv4 } from "uuid";

/** What a stack builds its layers with, on a profile that doesn't exist. */
const context = () =>
  Layer.mergeAll(
    AuthProvidersLive,
    Layer.sync(ArtifactStore, createArtifactStore),
    Layer.succeed(Stage, "test"),
    Layer.succeed(Stack, {
      name: "test",
      stage: "test",
      resources: {},
      bindings: {},
      actions: {},
    }),
    Layer.succeed(AlchemyContext, { dev: false, adopt: false, dotAlchemy: ".alchemy" }),
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({ ALCHEMY_PROFILE: `non-existent-${uuidv4()}` }),
    ),
    ProfileStoreLive,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, SecureRandom.layerWebCrypto),
    ),
  );

it.live(
  "building the AWS provider layers rejects an unknown explicit profile",
  () =>
    Effect.gen(function* () {
      // AWSEnvironment is constructed lazily so `alchemy dev` can build
      // provider layers without credentials. The unknown-profile rejection
      // surfaces on first use, not at `Layer.build`.
      const result = yield* Effect.result(
        Effect.sandbox(AWSEnvironment.current.pipe(Effect.provide(AWS.providers()))),
      );
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(String(result.failure)).toContain("does not exist");
        expect(String(result.failure)).toContain("alchemy profile create");
      }
    }).pipe(Effect.provide(context())),
  { tags: ["unit", "provider:aws", "local"] },
);

/** An environment that needs no profile, told apart by its account and region. */
const fixedEnvironment = (accountId: string, region: string) =>
  Layer.succeed(
    AWSEnvironment,
    Effect.succeed({
      accountId,
      region,
      credentials: Effect.succeed({
        accessKeyId: Redacted.make(`${accountId}-key`),
        secretAccessKey: Redacted.make(`${accountId}-secret`),
        sessionToken: undefined,
        region,
      }),
    }),
  );
const STORE = { accountId: "111111111111", region: "us-west-2" };
const OWN = { accountId: "222222222222", region: "eu-west-1" };
const storeEnvironment = fixedEnvironment(STORE.accountId, STORE.region);
const ownEnvironment = fixedEnvironment(OWN.accountId, OWN.region);

/** What a stack's program and its S3 bucket provider see of the environment. */
const seenBy = <E, R>(options: {
  readonly providers: Layer.Layer<any, E, R>;
  readonly state: ReturnType<typeof AWS.state>;
}) =>
  Alchemy.Stack(
    "StateEnvironment",
    options as any,
    Effect.gen(function* () {
      const { accountId, region } = yield* AWSEnvironment.current;
      const credentials = yield* yield* Credentials;
      return {
        accountId,
        region,
        sdkRegion: yield* yield* Region,
        accessKeyId: Redacted.value(credentials.accessKeyId),
      };
    }) as any,
  ).pipe(
    Effect.map(({ output }) => output),
    Effect.scoped,
    Effect.provide(context()),
  );
const seen = ({ accountId, region }: typeof OWN) => ({
  accountId,
  region,
  sdkRegion: region,
  accessKeyId: `${accountId}-key`,
});

for (const backend of ["dynamodb", "s3"] as const) {
  const state = (environment: typeof storeEnvironment) =>
    AWS.state(backend === "s3" ? { backend } : {}).pipe(Layer.provide(environment));

  it.live(
    `AWS providers keep their own environment next to a ${backend} AWS.state()`,
    () =>
      Effect.gen(function* () {
        const provided = yield* seenBy({
          providers: AWS.providers().pipe(Layer.provide(ownEnvironment)),
          state: state(storeEnvironment),
        });
        expect(provided).toEqual(seen(OWN));

        // The same layer given to both is the providers' own too.
        const shared = yield* seenBy({
          providers: AWS.providers().pipe(Layer.provide(ownEnvironment)),
          state: state(ownEnvironment),
        });
        expect(shared).toEqual(seen(OWN));
      }),
    { tags: ["unit", "provider:aws", "local"] },
  );

  it.live(
    `an environment given only to a ${backend} AWS.state() is not the providers'`,
    () =>
      Effect.gen(function* () {
        // Without one of their own the providers use the profile, which
        // doesn't exist here, rather than the store's account.
        const result = yield* seenBy({
          providers: AWS.providers(),
          state: state(storeEnvironment),
        }).pipe(Effect.sandbox, Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(String(result.failure)).toContain("does not exist");
        }

        // Nor is an AWS.region(...) given only to the store.
        const regional = yield* seenBy({
          providers: AWS.providers().pipe(Layer.provide(ownEnvironment)),
          state: state(storeEnvironment).pipe(Layer.provide(AWS.region("ap-south-1"))),
        });
        expect(regional).toEqual(seen(OWN));
      }),
    { tags: ["unit", "provider:aws", "local"] },
  );

  // https://github.com/alchemy-run/alchemy/issues/4411
  it.live(
    `providers registered without an environment use the ${backend} AWS.state()'s`,
    () =>
      Effect.gen(function* () {
        const output = yield* seenBy({
          providers: AWS.S3.BucketProvider(),
          state: state(storeEnvironment),
        });
        expect(output).toEqual(seen(STORE));
      }),
    { tags: ["unit", "provider:aws", "local"] },
  );
}

// The profile's own environment, moved to another region. Providing it to
// `AWS.providers()` / `AWS.state()` from outside must win over the built-in
// profile default — the region makes it observable.
const PROVIDED_REGION = "us-east-2";
const providedEnvironment = Layer.effect(
  AWSEnvironment,
  Effect.gen(function* () {
    const profileEnvironment = yield* AWSEnvironment;
    return Effect.map(profileEnvironment, (environment) => ({
      ...environment,
      region: PROVIDED_REGION,
    }));
  }),
).pipe(Layer.provide(AWS.providers()));

const provided = Test.make({
  providers: AWS.providers().pipe(Layer.provide(providedEnvironment)),
});

// A dev run (`ALCHEMY_TEST_DEV`, as the floci suite sets) emulates the
// bucket in floci's one region, so the provided region is only observable
// against live providers.
provided.test.provider.skipIf(!!process.env.ALCHEMY_TEST_DEV)(
  "a provided AWSEnvironment drives providers() and state()",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Resources deploy with the provided environment.
      const bucket = yield* stack.deploy(
        AWS.S3.Bucket("ProvidedEnvironmentBucket", { forceDestroy: true }),
      );
      expect(bucket.region).toBe(PROVIDED_REGION);
      const location = yield* s3.getBucketLocation({ Bucket: bucket.bucketName });
      expect(location.LocationConstraint).toBe(PROVIDED_REGION);

      // The state store uses the same provided environment: a round-trip
      // against the bucket in that region.
      const state = yield* (yield* State).pipe(
        Effect.provide(
          AWS.state({ bucketName: bucket.bucketName, prefix: "provided-environment" }).pipe(
            Layer.provide(providedEnvironment),
          ),
        ),
      );
      const row = {
        resourceType: "test:resource",
        namespace: undefined,
        fqn: "Provided",
        logicalId: "Provided",
        instanceId: "instance-provided",
        providerVersion: 1,
        status: "created",
        downstream: [],
        bindings: [],
        props: {},
        attr: { value: "provided" },
      } as unknown as ResourceState;
      const key = { stack: "ProvidedEnvironmentStack", stage: "provided" };
      yield* state.set({ ...key, fqn: row.fqn, value: row });
      expect(yield* state.get({ ...key, fqn: row.fqn })).toEqual(row);
      yield* state.deleteStack(key);

      yield* stack.destroy();
    }),
  {
    tags: ["provider:aws", "provider:aws:s3", "provider:aws:statestore", "live"],
    timeout: 180_000,
  },
);

const regional = Test.make({
  providers: AWS.providers().pipe(Layer.provideMerge(AWS.region(PROVIDED_REGION))),
});

// `AWS.region(...)` overrides the profile's region, like `GCP.region(...)`
// and `Azure.location(...)`.
regional.test.provider.skipIf(!!process.env.ALCHEMY_TEST_DEV)(
  "AWS.region overrides the profile's region",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bucket = yield* stack.deploy(
        AWS.S3.Bucket("RegionOverrideBucket", { forceDestroy: true }),
      );
      expect(bucket.region).toBe(PROVIDED_REGION);
      const location = yield* s3.getBucketLocation({ Bucket: bucket.bucketName });
      expect(location.LocationConstraint).toBe(PROVIDED_REGION);

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:s3", "live"], timeout: 180_000 },
);
