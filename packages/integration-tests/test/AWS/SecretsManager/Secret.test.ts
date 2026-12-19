import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import type { PolicyDocument } from "@alchemy.run/aws/IAM/Policy";
import { normalizePolicyDocument } from "@alchemy.run/aws/IAM/Policy";
import { Secret } from "@alchemy.run/aws/SecretsManager/Secret";
import { assert, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import { apply } from "alchemy/Apply";
import * as Provider from "alchemy/Provider";
import { State, StateStoreError } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { driftOf, repairDrift, waitForDrift } from "../drift.ts";

const { test, deploy, destroy } = Test.make({ providers: AWS.providers() });

class SecretNotListed extends Data.TaggedError("SecretNotListed") {}

class ResourcePolicyNotAttached extends Data.TaggedError("ResourcePolicyNotAttached") {}

class SecretStillExists extends Data.TaggedError("SecretStillExists") {}

class SecretVersionNotVisible extends Data.TaggedError("SecretVersionNotVisible")<{
  readonly expectedVersionId: string;
  readonly observedVersionId: string | undefined;
  readonly descriptionMatches: boolean;
}> {}

// Read APIs propagate independently and can return older snapshots on later calls.
const readCurrentSecret = Effect.fn(function* (
  secretArn: string,
  versionId: string,
  description: string,
) {
  return yield* Effect.retry(
    Effect.gen(function* () {
      const value = yield* secretsmanager.getSecretValue({ SecretId: secretArn });
      const described = yield* secretsmanager.describeSecret({ SecretId: secretArn });
      if (
        value.VersionId !== versionId ||
        !value.VersionStages?.includes("AWSCURRENT") ||
        described.Description !== description ||
        !described.VersionIdsToStages?.[versionId]?.includes("AWSCURRENT")
      ) {
        return yield* Effect.fail(
          new SecretVersionNotVisible({
            expectedVersionId: versionId,
            observedVersionId: value.VersionId,
            descriptionMatches: described.Description === description,
          }),
        );
      }
      return { value, described };
    }).pipe(
      Effect.tapError((error) =>
        error._tag === "SecretVersionNotVisible"
          ? Effect.logInfo("Waiting for secret version visibility", error)
          : Effect.void,
      ),
    ),
    {
      while: (error) =>
        error._tag === "SecretVersionNotVisible" || error._tag === "ResourceNotFoundException",
      schedule: Schedule.fixed("2 seconds"),
      times: 10,
    },
  );
});

const unwrapBinary = (
  value: Uint8Array | Redacted.Redacted<Uint8Array> | undefined,
): Uint8Array | undefined =>
  value === undefined ? undefined : value instanceof Uint8Array ? value : Redacted.value(value);

const decodeGeneratedSecret = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ username: Schema.String, password: Schema.String })),
);

// Typed wait-until-gone: the provider deletes with
// `ForceDeleteWithoutRecovery`, which completes asynchronously — poll
// `describeSecret` (bounded) until it fails with the typed
// `ResourceNotFoundException`.
const assertSecretDeleted = (secretArn: string) =>
  secretsmanager.describeSecret({ SecretId: secretArn }).pipe(
    Effect.flatMap(() => Effect.fail(new SecretStillExists())),
    Effect.retry({
      while: (e) => e._tag === "SecretStillExists",
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
  );

test.provider(
  "create, update value, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const secret = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("LifecycleSecret", {
            description: "lifecycle v1",
            secretString: Redacted.make("initial-value"),
            tags: { Environment: "test" },
          });
        }),
      );

      expect(secret.secretArn).toContain("arn:aws:secretsmanager:");
      expect(secret.secretName).toBeTruthy();
      expect(secret.versionId).toBeTruthy();

      // Out-of-band verification via distilled.
      const { value: v1 } = yield* readCurrentSecret(
        secret.secretArn,
        secret.versionId!,
        "lifecycle v1",
      );
      expect(v1.VersionId).toBe(secret.versionId);
      expect(v1.VersionStages).toContain("AWSCURRENT");
      expect(v1.SecretString?.pipe(Redacted.value)).toBe("initial-value");

      // Update the value + description in place (no replacement).
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("LifecycleSecret", {
            description: "lifecycle v2",
            secretString: Redacted.make("updated-value"),
            tags: { Environment: "test" },
          });
        }),
      );

      expect(updated.secretArn).toBe(secret.secretArn);
      expect(updated.versionId).toBeTruthy();
      expect(updated.versionId).not.toBe(secret.versionId);

      const { value: v2, described } = yield* readCurrentSecret(
        secret.secretArn,
        updated.versionId!,
        "lifecycle v2",
      );
      expect(v2.VersionId).toBe(updated.versionId);
      expect(v2.VersionStages).toContain("AWSCURRENT");
      expect(v2.SecretString?.pipe(Redacted.value)).toBe("updated-value");

      expect(described.Description).toBe("lifecycle v2");
      expect(updated.description).toBe(described.Description);
      expect(described.VersionIdsToStages?.[updated.versionId!]).toContain("AWSCURRENT");

      // Redeploying the same value, with a metadata change and then forced,
      // writes no new version.
      const unchanged = (description: string) =>
        Secret("LifecycleSecret", {
          description,
          secretString: Redacted.make("updated-value"),
          tags: { Environment: "test" },
        });
      const relabeled = yield* stack.deploy(unchanged("lifecycle v3"));
      expect(relabeled.versionId).toBe(updated.versionId);
      const forced = yield* stack.deploy(unchanged("lifecycle v3"), { force: true });
      expect(forced.versionId).toBe(updated.versionId);
      const { described: afterRedeploys } = yield* readCurrentSecret(
        secret.secretArn,
        updated.versionId!,
        "lifecycle v3",
      );
      expect(Object.keys(afterRedeploys.VersionIdsToStages ?? {}).sort()).toEqual(
        Object.keys(described.VersionIdsToStages ?? {}).sort(),
      );

      yield* stack.destroy();

      yield* assertSecretDeleted(secret.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

test.provider(
  "generated password changes only when its generation configuration changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string, passwordLength = 32) =>
        Secret("GeneratedSecret", {
          description,
          generateSecretString: {
            secretStringTemplate: '{"username":"app"}',
            generateStringKey: "password",
            PasswordLength: passwordLength,
          },
          tags: { Environment: "test", description },
        });
      const created = yield* stack.deploy(program("initial"));
      expect(created.versionId).toBeTruthy();
      const { value: initial, described: initialDescription } = yield* readCurrentSecret(
        created.secretArn,
        created.versionId!,
        "initial",
      );
      expect(Object.keys(initialDescription.VersionIdsToStages ?? {})).toEqual([created.versionId]);

      const updated = yield* stack.deploy(program("updated metadata"));
      expect(updated.secretArn).toBe(created.secretArn);
      expect(updated.versionId).toBe(created.versionId);
      const { value: afterMetadata, described } = yield* readCurrentSecret(
        updated.secretArn,
        created.versionId!,
        "updated metadata",
      );
      expect(afterMetadata.SecretString?.pipe(Redacted.value)).toBe(
        initial.SecretString?.pipe(Redacted.value),
      );
      expect(described.Tags).toContainEqual({ Key: "description", Value: "updated metadata" });
      expect(Object.keys(described.VersionIdsToStages ?? {})).toEqual([created.versionId]);

      const forced = yield* stack.deploy(program("updated metadata"), { force: true });
      expect(forced.versionId).toBe(created.versionId);

      yield* secretsmanager.tagResource({
        SecretId: created.secretArn,
        Tags: [{ Key: "description", Value: "out-of-band" }],
      });
      expect((yield* waitForDrift(stack, "GeneratedSecret", "drifted"))?.action).toBe("drifted");
      const repaired = yield* repairDrift(stack);
      expect(repaired.resources.GeneratedSecret?.action).toBe("repaired");
      expect((yield* waitForDrift(stack, "GeneratedSecret", "unchanged"))?.action).toBe(
        "unchanged",
      );
      const { value: afterRepair } = yield* readCurrentSecret(
        created.secretArn,
        created.versionId!,
        "updated metadata",
      );
      expect(afterRepair.SecretString?.pipe(Redacted.value)).toBe(
        initial.SecretString?.pipe(Redacted.value),
      );

      const rotated = yield* stack.deploy(program("new password length", 40));
      expect(rotated.secretArn).toBe(created.secretArn);
      expect(rotated.versionId).toBeTruthy();
      expect(rotated.versionId).not.toBe(created.versionId);
      const { value: next, described: afterRotation } = yield* readCurrentSecret(
        rotated.secretArn,
        rotated.versionId!,
        "new password length",
      );
      expect(next.SecretString?.pipe(Redacted.value)).not.toBe(
        initial.SecretString?.pipe(Redacted.value),
      );
      const payload = yield* decodeGeneratedSecret(next.SecretString?.pipe(Redacted.value));
      expect(payload.password).toHaveLength(40);
      expect(payload.username).toBe("app");
      expect(afterRotation.VersionIdsToStages?.[created.versionId!]).toContain("AWSPREVIOUS");

      const redeployed = yield* stack.deploy(program("new password length", 40), { force: true });
      expect(redeployed.versionId).toBe(rotated.versionId);

      // An external rotation also has an authoritative AWSCURRENT version.
      // Drift repair must not generate a third password to replace it.
      const external = yield* secretsmanager.putSecretValue({
        SecretId: created.secretArn,
        SecretString: Redacted.make(
          '{"username":"app","password":"externally-rotated-test-value"}',
        ),
      });
      expect((yield* waitForDrift(stack, "GeneratedSecret", "drifted"))?.action).toBe("drifted");
      expect((yield* repairDrift(stack)).resources.GeneratedSecret?.action).toBe("repaired");
      expect((yield* waitForDrift(stack, "GeneratedSecret", "unchanged"))?.action).toBe(
        "unchanged",
      );
      const { value: externalValue } = yield* readCurrentSecret(
        created.secretArn,
        external.VersionId!,
        "new password length",
      );
      expect(externalValue.VersionId).toBe(external.VersionId);

      // Missing resources are still recreated with a value, rather than
      // treating a previously managed version as proof of existence.
      yield* secretsmanager.deleteSecret({
        SecretId: created.secretArn,
        ForceDeleteWithoutRecovery: true,
      });
      yield* assertSecretDeleted(created.secretArn);
      expect((yield* repairDrift(stack)).resources.GeneratedSecret?.action).toBe("recreated");
      const recreated = yield* stack.deploy(program("new password length", 40));
      expect(recreated.secretName).toBe(created.secretName);
      expect(recreated.versionId).toBeTruthy();
      expect(recreated.versionId).not.toBe(external.VersionId);
      const { value: recreatedValue, described: recreatedDescription } = yield* readCurrentSecret(
        recreated.secretArn,
        recreated.versionId!,
        "new password length",
      );
      expect(Object.keys(recreatedDescription.VersionIdsToStages ?? {})).toEqual([
        recreated.versionId,
      ]);
      expect(
        (yield* decodeGeneratedSecret(recreatedValue.SecretString?.pipe(Redacted.value))).password,
      ).toHaveLength(40);

      yield* stack.destroy();
      yield* assertSecretDeleted(recreated.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"], timeout: 180_000 },
);

test.provider(
  "adopting a populated secret preserves its generated value; an empty secret is initialized",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-test-generated-adoption-${stack.stage}`;
      const populated = yield* secretsmanager.createSecret({
        Name: name,
        SecretString: Redacted.make('{"username":"app","password":"existing-test-value"}'),
      });
      const desired = { secretStringTemplate: '{"username":"app"}', PasswordLength: 32 };
      const adopted = yield* stack.deploy(
        Secret("AdoptedSecret", {
          name,
          description: "adopted",
          generateSecretString: desired,
        }).pipe(adopt(true)),
      );
      expect(adopted.secretArn).toBe(populated.ARN);
      expect(adopted.versionId).toBe(populated.VersionId);
      const { value } = yield* readCurrentSecret(
        adopted.secretArn,
        populated.VersionId!,
        "adopted",
      );
      expect(value.SecretString?.pipe(Redacted.value)).toBe(
        '{"username":"app","password":"existing-test-value"}',
      );

      const program = (generate: boolean) =>
        Effect.gen(function* () {
          const retained = yield* Secret("AdoptedSecret", {
            name,
            description: "adopted",
            generateSecretString: desired,
          });
          const empty = yield* Secret("EmptySecret", {
            description: "empty then initialized",
            generateSecretString: generate ? desired : undefined,
          });
          return { retained, empty };
        });
      const { empty } = yield* stack.deploy(program(false));
      // AWS permits a secret without a value; Floci's CreateSecret currently
      // assigns AWSCURRENT even when neither value field was supplied. Use
      // the observed version inventory as the baseline on both backends.
      const beforeInitialization = yield* secretsmanager.describeSecret({
        SecretId: empty.secretArn,
      });
      const initialized = yield* stack.deploy(program(true));
      expect(initialized.retained.versionId).toBe(populated.VersionId);
      expect(initialized.empty.secretArn).toBe(empty.secretArn);
      expect(initialized.empty.versionId).toBeTruthy();
      expect(initialized.empty.versionId).not.toBe(empty.versionId);
      const { value: initializedValue, described } = yield* readCurrentSecret(
        empty.secretArn,
        initialized.empty.versionId!,
        "empty then initialized",
      );
      expect(Object.keys(described.VersionIdsToStages ?? {}).sort()).toEqual(
        [
          ...Object.keys(beforeInitialization.VersionIdsToStages ?? {}),
          initialized.empty.versionId!,
        ].sort(),
      );
      const payload = yield* decodeGeneratedSecret(
        initializedValue.SecretString?.pipe(Redacted.value),
      );
      expect(payload.username).toBe("app");
      expect(payload.password).toHaveLength(32);

      yield* stack.destroy();
      yield* assertSecretDeleted(adopted.secretArn);
      yield* assertSecretDeleted(empty.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"], timeout: 180_000 },
);

test.provider(
  "retrying an interrupted generated-password update does not create another version",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (length: number) =>
        Secret("InterruptedSecret", {
          description: "recoverable rotation",
          generateSecretString: { PasswordLength: length },
        });
      const initial = yield* stack.deploy(program(32));
      const plan = yield* stack.plan(program(40));
      const state = yield* yield* State;
      // Interrupt the actual engine at its terminal state commit, after the
      // real provider has successfully created the next secret version.
      const interrupted = yield* apply(plan).pipe(
        Effect.provideService(
          State,
          Effect.succeed({
            ...state,
            set: (request) =>
              request.fqn === "InterruptedSecret" && request.value.status === "updated"
                ? Effect.fail(new StateStoreError({ message: "Injected terminal commit failure" }))
                : state.set(request),
          }),
        ),
        Effect.exit,
      );
      assert(Exit.isFailure(interrupted));
      expect(Cause.pretty(interrupted.cause)).toContain("Injected terminal commit failure");
      const pending = yield* state.get({
        stack: stack.name,
        stage: stack.stage,
        fqn: "InterruptedSecret",
      });
      expect(pending?.status).toBe("updating");
      const observed = yield* secretsmanager.describeSecret({ SecretId: initial.secretArn }).pipe(
        Effect.repeat({
          until: (secret) =>
            !secret.VersionIdsToStages?.[initial.versionId!]?.includes("AWSCURRENT"),
          schedule: Schedule.spaced("1 second"),
          times: 10,
        }),
      );
      const rotatedVersion = Object.entries(observed.VersionIdsToStages ?? {}).find(([, stages]) =>
        stages?.includes("AWSCURRENT"),
      )?.[0];
      expect(rotatedVersion).toBeTruthy();
      expect(rotatedVersion).not.toBe(initial.versionId);

      const resumed = yield* stack.deploy(program(40));
      expect(resumed.versionId).toBe(rotatedVersion);
      const { described } = yield* readCurrentSecret(
        initial.secretArn,
        rotatedVersion!,
        "recoverable rotation",
      );
      expect(Object.keys(described.VersionIdsToStages ?? {}).sort()).toEqual(
        Object.keys(observed.VersionIdsToStages ?? {}).sort(),
      );

      yield* stack.destroy();
      yield* assertSecretDeleted(initial.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"], timeout: 180_000 },
);

// `recoveryWindowInDays` opts out of force deletion: removing the secret
// schedules it for deletion (still describable, `DeletedDate` set), and
// re-adding the same `Secret` restores that secret rather than failing on a
// name that is pending deletion. Restoring needs a stable `name` (a re-added
// resource otherwise gets a fresh generated name); it is scoped to the test
// stage. Cleanup force-deletes out-of-band so the scheduled secret does not
// linger for the window.
test.provider(
  "recovery window: removal schedules deletion, re-adding restores",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (included: boolean) =>
        Effect.gen(function* () {
          if (!included) return {};
          const secret = yield* Secret("RecoverableSecret", {
            name: `alchemy-test-recoverable-${stack.stage}`,
            description: "recoverable",
            secretString: Redacted.make("recoverable-value"),
            recoveryWindowInDays: 7,
          });
          const generated = yield* Secret("RecoverableGeneratedSecret", {
            name: `alchemy-test-recoverable-generated-${stack.stage}`,
            description: "recoverable",
            generateSecretString: { PasswordLength: 32 },
            recoveryWindowInDays: 7,
          });
          return { secret, generated };
        });

      // DescribeSecret is eventually consistent after DeleteSecret /
      // RestoreSecret; poll (bounded) until the deletion state shows.
      const describeUntil = (secretArn: string, scheduled: boolean) =>
        secretsmanager.describeSecret({ SecretId: secretArn }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (d): boolean => (d.DeletedDate !== undefined) === scheduled,
            times: 15,
          }),
        );

      const initial = yield* stack.deploy(program(true));
      const created = initial.secret!;
      const generated = initial.generated!;
      const { value: generatedValue } = yield* readCurrentSecret(
        generated.secretArn,
        generated.versionId!,
        "recoverable",
      );

      // Removal schedules deletion instead of force-deleting.
      yield* stack.deploy(program(false));
      const scheduled = yield* describeUntil(created.secretArn, true);
      expect(scheduled.DeletedDate).toBeDefined();
      expect((yield* describeUntil(generated.secretArn, true)).DeletedDate).toBeDefined();

      // Re-adding restores the same secret.
      const readded = yield* stack.deploy(program(true));
      const restored = readded.secret!;
      expect(restored.secretArn).toBe(created.secretArn);
      const live = yield* describeUntil(created.secretArn, false);
      expect(live.DeletedDate).toBeUndefined();
      expect(live.Description).toBe("recoverable");
      expect(readded.generated!.secretArn).toBe(generated.secretArn);
      expect(readded.generated!.versionId).toBe(generated.versionId);
      const { value: restoredValue } = yield* readCurrentSecret(
        generated.secretArn,
        generated.versionId!,
        "recoverable",
      );
      expect(restoredValue.SecretString?.pipe(Redacted.value)).toBe(
        generatedValue.SecretString?.pipe(Redacted.value),
      );

      // Destroy schedules it again; then force-delete so nothing lingers.
      yield* stack.destroy();
      for (const resource of [created, generated]) {
        const afterDestroy = yield* describeUntil(resource.secretArn, true);
        expect(afterDestroy.DeletedDate).toBeDefined();
        yield* secretsmanager
          .deleteSecret({ SecretId: resource.secretArn, ForceDeleteWithoutRecovery: true })
          .pipe(
            // Briefly unfindable right after being scheduled; retry (bounded).
            Effect.retry({
              while: (e) => e._tag === "ResourceNotFoundException",
              schedule: Schedule.spaced("1 second"),
              times: 10,
            }),
          );
        yield* assertSecretDeleted(resource.secretArn);
      }
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

// The recovery window is validated before any API call: DeleteSecret only
// accepts a whole number of days from 7 to 30.
test.provider(
  "recovery window outside 7..30 fails before creating anything",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-test-bad-window-${stack.stage}`;
      const failure = yield* stack
        .deploy(
          Secret("BadWindowSecret", {
            name,
            secretString: Redacted.make("value"),
            recoveryWindowInDays: 3,
          }),
        )
        .pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "SecretRecoveryWindowOutOfRange" });
      const absent = yield* secretsmanager.describeSecret({ SecretId: name }).pipe(Effect.flip);
      expect(absent._tag).toBe("ResourceNotFoundException");
      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

// A pending secret this resource did not create (no ownership tags) is never
// restored: the deploy fails with OwnedBySomeoneElse and the secret stays
// scheduled for deletion.
test.provider(
  "recovery window never restores a foreign pending secret",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-test-foreign-pending-${stack.stage}`;
      const foreign = yield* secretsmanager.createSecret({
        Name: name,
        SecretString: Redacted.make("foreign"),
      });
      yield* secretsmanager.deleteSecret({ SecretId: foreign.ARN!, RecoveryWindowInDays: 7 });

      const failure = yield* stack
        .deploy(
          Secret("ForeignNameSecret", {
            name,
            secretString: Redacted.make("mine"),
            recoveryWindowInDays: 7,
          }),
        )
        .pipe(Effect.flip);
      expect(failure).toMatchObject({ _tag: "OwnedBySomeoneElse" });
      const still = yield* secretsmanager.describeSecret({ SecretId: foreign.ARN! });
      expect(still.DeletedDate).toBeDefined();

      yield* stack.destroy();
      yield* secretsmanager
        .deleteSecret({ SecretId: foreign.ARN!, ForceDeleteWithoutRecovery: true })
        .pipe(
          Effect.retry({
            while: (e) => e._tag === "ResourceNotFoundException",
            schedule: Schedule.spaced("1 second"),
            times: 10,
          }),
        );
      yield* assertSecretDeleted(foreign.ARN!);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

// Audit: `secretBinary` is declared as `Redacted.Redacted<Uint8Array>` — this
// exercises the Redacted conversion end-to-end at deploy time: create with a
// binary value, verify the exact bytes on the wire out-of-band via distilled,
// rotate the binary value in place, and verify the new bytes.
// Deterministic checked-in constants (never generated at test time),
// exercising non-UTF8 bytes through the base64 transport.
const BINARY_V1 = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
const BINARY_V2 = new Uint8Array([42, 7, 128, 129, 130, 0, 255]);

test.provider(
  "binary secret value round-trips (Redacted prop)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const secret = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("BinaryLifecycleSecret", {
            description: "binary lifecycle v1",
            secretBinary: Redacted.make(BINARY_V1),
          });
        }),
      );

      expect(secret.secretArn).toContain("arn:aws:secretsmanager:");
      expect(secret.versionId).toBeTruthy();

      // Out-of-band verification via distilled: exact bytes on the wire.
      const { value: v1 } = yield* readCurrentSecret(
        secret.secretArn,
        secret.versionId!,
        "binary lifecycle v1",
      );
      expect(v1.VersionId).toBe(secret.versionId);
      expect(v1.VersionStages).toContain("AWSCURRENT");
      expect(Array.from(unwrapBinary(v1.SecretBinary)!)).toEqual(Array.from(BINARY_V1));
      expect(v1.SecretString?.pipe(Redacted.value)).toBeUndefined();

      // Rotate the binary value in place (no replacement).
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("BinaryLifecycleSecret", {
            description: "binary lifecycle v2",
            secretBinary: Redacted.make(BINARY_V2),
          });
        }),
      );
      expect(updated.secretArn).toBe(secret.secretArn);
      expect(updated.versionId).toBeTruthy();
      expect(updated.versionId).not.toBe(secret.versionId);

      const { value: v2, described } = yield* readCurrentSecret(
        secret.secretArn,
        updated.versionId!,
        "binary lifecycle v2",
      );
      expect(v2.VersionId).toBe(updated.versionId);
      expect(v2.VersionStages).toContain("AWSCURRENT");
      expect(Array.from(unwrapBinary(v2.SecretBinary)!)).toEqual(Array.from(BINARY_V2));
      expect(v2.SecretString?.pipe(Redacted.value)).toBeUndefined();

      expect(described.Description).toBe("binary lifecycle v2");
      expect(updated.description).toBe(described.Description);
      expect(described.VersionIdsToStages?.[updated.versionId!]).toContain("AWSCURRENT");

      // A forced redeploy of the same bytes writes no new version.
      const forced = yield* stack.deploy(
        Secret("BinaryLifecycleSecret", {
          description: "binary lifecycle v2",
          secretBinary: Redacted.make(BINARY_V2),
        }),
        { force: true },
      );
      expect(forced.versionId).toBe(updated.versionId);
      const { described: afterForce } = yield* readCurrentSecret(
        secret.secretArn,
        updated.versionId!,
        "binary lifecycle v2",
      );
      expect(Object.keys(afterForce.VersionIdsToStages ?? {}).sort()).toEqual(
        Object.keys(described.VersionIdsToStages ?? {}).sort(),
      );

      yield* stack.destroy();
      yield* assertSecretDeleted(secret.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

// PolicyDocument adoption: a typed `resourcePolicy` deploys, the attached
// policy round-trips (normalized comparison), and re-deploying the identical
// document is clean — reconcile diffs `normalizePolicyDocument(observed)`
// against `normalizePolicyDocument(desired)` and skips `PutResourcePolicy`
// on equivalence. Removing the prop detaches the policy.
test.provider(
  "resource policy deploys and re-deploys clean",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* AWSEnvironment.current;
      const resourcePolicy: PolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "AllowAccountRead",
            Effect: "Allow",
            Principal: { AWS: `arn:aws:iam::${accountId}:root` },
            Action: ["secretsmanager:GetSecretValue"],
            Resource: "*",
          },
        ],
      };

      const secret = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("PolicySecret", {
            description: "resource policy round-trip",
            secretString: Redacted.make("policy-value"),
            resourcePolicy,
          });
        }),
      );

      // Out-of-band verification via distilled: the attached policy is
      // equivalent to the typed document (bounded retry through propagation).
      const attached = yield* secretsmanager.getResourcePolicy({ SecretId: secret.secretArn }).pipe(
        Effect.flatMap((response) =>
          response.ResourcePolicy === undefined
            ? Effect.fail(new ResourcePolicyNotAttached())
            : Effect.succeed(response.ResourcePolicy),
        ),
        Effect.retry({
          while: (e) => e._tag === "ResourcePolicyNotAttached",
          schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(5)]),
        }),
      );
      expect(normalizePolicyDocument(attached)).toBe(normalizePolicyDocument(resourcePolicy));

      // Re-deploy the identical PolicyDocument — must be a clean no-op.
      const redeployed = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("PolicySecret", {
            description: "resource policy round-trip",
            secretString: Redacted.make("policy-value"),
            resourcePolicy,
          });
        }),
      );
      expect(redeployed.secretArn).toBe(secret.secretArn);

      const afterRedeploy = yield* secretsmanager.getResourcePolicy({ SecretId: secret.secretArn });
      expect(afterRedeploy.ResourcePolicy).toBeTruthy();
      expect(normalizePolicyDocument(afterRedeploy.ResourcePolicy ?? "")).toBe(
        normalizePolicyDocument(resourcePolicy),
      );

      // Removing the prop detaches the policy.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("PolicySecret", {
            description: "resource policy round-trip",
            secretString: Redacted.make("policy-value"),
          });
        }),
      );
      const removed = yield* secretsmanager.getResourcePolicy({ SecretId: secret.secretArn });
      expect(removed.ResourcePolicy).toBeUndefined();

      yield* stack.destroy();
      yield* assertSecretDeleted(secret.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:iam", "provider:aws:secretsmanager", "live"] },
);

// `blockPublicPolicy` is checked by AWS only on the `PutResourcePolicy` call
// that carries it, so turning it on over an unchanged public policy must
// still re-put the policy and fail, rather than leave it attached.
test.provider(
  "blockPublicPolicy refuses a public policy, including one already attached",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* AWSEnvironment.current;
      const publicPolicy: PolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "AllowAnyoneRead",
            Effect: "Allow",
            Principal: { AWS: "*" },
            Action: ["secretsmanager:GetSecretValue"],
            Resource: "*",
          },
        ],
      };
      const accountPolicy: PolicyDocument = {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "AllowAccountRead",
            Effect: "Allow",
            Principal: { AWS: `arn:aws:iam::${accountId}:root` },
            Action: ["secretsmanager:GetSecretValue"],
            Resource: "*",
          },
        ],
      };
      const deploy = (resourcePolicy: PolicyDocument, blockPublicPolicy?: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            return yield* Secret("BlockPublicPolicySecret", {
              secretString: Redacted.make("block-public-value"),
              resourcePolicy,
              blockPublicPolicy,
            });
          }),
        );

      // The flag is off by default, so a public policy attaches.
      const secret = yield* deploy(publicPolicy);
      const attached = yield* secretsmanager.getResourcePolicy({ SecretId: secret.secretArn });
      expect(normalizePolicyDocument(attached.ResourcePolicy ?? "")).toBe(
        normalizePolicyDocument(publicPolicy),
      );

      // Turning the flag on over the same policy fails the deploy.
      const failure = yield* deploy(publicPolicy, true).pipe(Effect.flip);
      expect(failure._tag).toBe("PublicPolicyException");

      // An account-scoped policy passes the check and replaces the public one.
      yield* deploy(accountPolicy, true);
      const replaced = yield* secretsmanager.getResourcePolicy({ SecretId: secret.secretArn });
      expect(normalizePolicyDocument(replaced.ResourcePolicy ?? "")).toBe(
        normalizePolicyDocument(accountPolicy),
      );

      yield* stack.destroy();
      yield* assertSecretDeleted(secret.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:iam", "provider:aws:secretsmanager", "live"] },
);

// Canonical `list()` test (AWS account/region-scoped collection): deploy a real
// secret, resolve the provider from context via the typed `findProvider`, call
// `list()`, and assert the deployed secret appears in the exhaustively-paginated
// result. `listSecrets` is eventually consistent, so the assertion retries with
// a bounded schedule until the new secret surfaces.
test.provider(
  "list enumerates the deployed secret",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const secret = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Secret("ListSecret", {
            description: "list lifecycle op coverage",
            secretString: Redacted.make("super-secret-value"),
            tags: { Environment: "test" },
          });
        }),
      );

      const provider = yield* Provider.findProvider(Secret);

      yield* Effect.gen(function* () {
        const all = yield* provider.list();
        const found = all.find((s) => s.secretArn === secret.secretArn);
        if (!found) {
          return yield* Effect.fail(new SecretNotListed());
        }
        // `list` hydrates the exact `read` Attributes shape (no plaintext value).
        expect(found.secretName).toBe(secret.secretName);
        expect(found.versionId).toBeUndefined();
        expect(found.tags.Environment).toBe("test");
      }).pipe(
        Effect.retry({
          while: (e) => e._tag === "SecretNotListed",
          schedule: Schedule.max([Schedule.exponential(500), Schedule.recurs(8)]),
        }),
      );

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);

// #2688: `read` must observe the live AWSCURRENT version and the resource
// policy, or a value written out of band reads as `unchanged`.
test.provider(
  "drift detects and repairs an out-of-band secret value",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const secret = yield* stack.deploy(
        Secret("DriftSecret", {
          secretString: Redacted.make("declared"),
          tags: { team: "declared" },
        }),
      );
      expect((yield* driftOf(stack, "DriftSecret"))?.action).toBe("unchanged");

      yield* secretsmanager.putSecretValue({
        SecretId: secret.secretArn,
        SecretString: Redacted.make("out-of-band"),
      });

      const drifted = yield* waitForDrift(stack, "DriftSecret", "drifted");
      expect(drifted?.attr?.versionId).not.toBe(secret.versionId);

      const repaired = yield* repairDrift(stack);
      expect(repaired.resources.DriftSecret?.action).toBe("repaired");
      expect((yield* waitForDrift(stack, "DriftSecret", "unchanged"))?.action).toBe("unchanged");
      const current = yield* secretsmanager.getSecretValue({ SecretId: secret.secretArn });
      expect(current.SecretString?.pipe(Redacted.value)).toBe("declared");

      yield* stack.destroy();
      yield* assertSecretDeleted(secret.secretArn);
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"], timeout: 180_000 },
);

test.provider(
  "AWS.Secrets loads a prefix across pages into stack Config",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const prefix = `alchemy-secrets-source-${stack.stage}/`;
      // More than BatchGetSecretValue's 20-item page, plus names that must
      // never become config keys. Values are deliberately not JSON objects.
      const indices = Array.from({ length: 23 }, (_, i) => i);
      const seeded = yield* stack.deploy(
        Effect.gen(function* () {
          const strings = yield* Effect.forEach(indices, (i) =>
            Secret(`Source${i}`, {
              name: `${prefix}KEY_${i}`,
              secretString: Redacted.make(`value-${i}`),
            }),
          );
          const nested = yield* Secret("NestedSource", {
            name: `${prefix}nested/KEY`,
            secretString: Redacted.make("nested-value"),
          });
          const binary = yield* Secret("BinarySource", {
            name: `${prefix}BINARY`,
            secretBinary: Redacted.make(BINARY_V1),
          });
          const outside = yield* Secret("OutsideSource", {
            name: `${prefix.slice(0, -1)}-other/OUTSIDE`,
            secretString: Redacted.make("outside-value"),
          });
          const prototype = yield* Secret("PrototypeSource", {
            name: `${prefix}__proto__`,
            secretString: Redacted.make("remote-prototype-value"),
          });
          return { strings, nested, binary, outside, prototype };
        }),
      );

      const { endpoint } = yield* AWSEnvironment.current;
      const client = yield* HttpClient.HttpClient;
      // The source uses real auth-provider resolution. In the Floci runner,
      // run with dummy AWS environment credentials and route its actual HTTP
      // requests to the emulator, not a stubbed HTTP/SDK response.
      const transport = endpoint
        ? client.pipe(
            HttpClient.mapRequest((request) => HttpClientRequest.setUrl(request, endpoint)),
          )
        : client;
      const source = AWS.Secrets(({ stage }) => ({
        prefix: `alchemy-secrets-source-${stage}/`,
      }));
      const consumer = Alchemy.Stack(
        `${stack.name}-consumer`,
        {
          providers: AWS.providers(),
          state: Alchemy.localState(),
          secrets: [
            ConfigProvider.layerAdd(
              ConfigProvider.fromUnknown({
                FALLBACK: "retained",
                ["__proto__"]: "earlier-prototype-value",
              }),
              { asPrimary: true },
            ),
            source.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, transport))),
            Alchemy.Secrets.ProcessEnv({ disabled: true }),
          ],
        },
        Effect.gen(function* () {
          const values = yield* Effect.forEach(indices, (i) => Config.Redacted(`KEY_${i}`));
          const nested = yield* Config.String("nested/KEY").pipe(Config.withDefault("absent"));
          const binary = yield* Config.String("BINARY").pipe(Config.withDefault("absent"));
          const outside = yield* Config.String("OUTSIDE").pipe(Config.withDefault("absent"));
          const fallback = yield* Config.String("FALLBACK");
          const prototype = yield* Config.Redacted("__proto__");
          // Never persist secret values as stack outputs.
          return {
            initialValuesMatch: values.every((value, i) => Redacted.value(value) === `value-${i}`),
            firstIsRotated: Redacted.value(values[0]!) === "rotated-value",
            remotePrototypeWins: Redacted.value(prototype) === "remote-prototype-value",
            excluded: [nested, binary, outside],
            fallback,
          };
        }),
      );

      const loaded = yield* deploy(consumer, { stage: stack.stage });
      expect(loaded.initialValuesMatch).toBe(true);
      expect(loaded.excluded).toEqual(["absent", "absent", "absent"]);
      expect(loaded.fallback).toBe("retained");
      expect(loaded.remotePrototypeWins).toBe(true);

      yield* secretsmanager.putSecretValue({
        SecretId: seeded.strings[0]!.secretArn,
        SecretString: "rotated-value",
      });
      const reloaded = yield* deploy(consumer, { stage: stack.stage });
      expect(reloaded.firstIsRotated).toBe(true);
      expect(reloaded.initialValuesMatch).toBe(false);

      yield* destroy(consumer, { stage: stack.stage });
      yield* stack.destroy();
      for (const secret of [
        ...seeded.strings,
        seeded.nested,
        seeded.binary,
        seeded.outside,
        seeded.prototype,
      ]) {
        yield* assertSecretDeleted(secret.secretArn);
      }
    }),
  { tags: ["provider:aws", "provider:aws:secretsmanager", "live"] },
);
