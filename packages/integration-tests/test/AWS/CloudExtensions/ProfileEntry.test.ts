import * as AWS from "@alchemy.run/aws";
import * as CloudExtensions from "@alchemy.run/aws/CloudExtensions";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import * as IAM from "@alchemy.run/aws/IAM";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

const getEntry = (profileIdentifier: string, identifier: string) =>
  cloudextensions
    .getProfileEntry({ profileIdentifier, identifier })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)));

const getProfile = (identifier: string) =>
  cloudextensions
    .getProfile({ identifier })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)));

type EntryOverrides = Omit<CloudExtensions.ProfileEntryProps, "profileId" | "extensionId">;

// Add the AWS AppConfig extension to a profile, change its settings, version
// policy and description in place, then destroy and verify out-of-band.
test.provider(
  "profile entry: add an extension, update settings and version policy, and destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (entryProps: EntryOverrides) =>
        Effect.gen(function* () {
          const profile = yield* CloudExtensions.Profile("Profile", {});
          const entry = yield* CloudExtensions.ProfileEntry("AppConfig", {
            profileId: profile.profileId,
            extensionId: "aws:appconfig",
            ...entryProps,
          });
          return {
            profileId: profile.profileId.as<string>(),
            profileEntryId: entry.profileEntryId.as<string>(),
            profileEntryArn: entry.profileEntryArn.as<string>(),
            approvedCapabilities: entry.approvedCapabilities.as<string[]>(),
            effectiveSettings: entry.effectiveSettings.as<Record<string, unknown>>(),
            resolvedVersion: entry.resolvedVersion.as<string | undefined>(),
          };
        });

      const created = yield* stack.deploy(
        program({
          approve: ["appconfigdata"],
          settings: { pollInterval: 15 },
          tags: { team: "platform" },
        }),
      );
      expect(created.profileEntryId).toBeTruthy();
      expect(created.approvedCapabilities).toEqual(["appconfigdata"]);
      expect(created.effectiveSettings.pollInterval).toBe(15);

      const observed = yield* getEntry(created.profileId, created.profileEntryId);
      expect(observed?.extensionId).toBe("aws:appconfig");
      expect(observed?.profileId).toBe(created.profileId);
      expect(observed?.effectiveSettings?.pollInterval).toBe(15);
      expect(Object.keys(observed?.approvedCapabilities ?? {})).toEqual(["appconfigdata"]);
      const tags = yield* cloudextensions.listTagsForResource({
        resourceArn: created.profileEntryArn,
      });
      expect(tags.tags?.["alchemy::id"]).toBe("AppConfig");
      expect(tags.tags?.team).toBe("platform");
      expect((yield* getProfile(created.profileId))?.entryCount).toBe(1);

      // Update settings, the version policy and the description in place.
      const updatedProps: EntryOverrides = {
        approve: ["appconfigdata"],
        description: "configuration for checkout",
        settings: { pollInterval: 30 },
        versionPolicy: { updateStrategy: "MANUAL", versionSelector: "1.0.0" },
        tags: { team: "platform" },
      };
      const updated = yield* stack.deploy(program(updatedProps));
      expect(updated.profileEntryId).toBe(created.profileEntryId);
      expect(updated.effectiveSettings.pollInterval).toBe(30);
      expect(updated.resolvedVersion).toBe("1.0.0");
      const after = yield* getEntry(created.profileId, created.profileEntryId);
      expect(after?.description).toBe("configuration for checkout");
      expect(after?.effectiveSettings?.pollInterval).toBe(30);
      expect(after?.versionPolicy?.updateStrategy).toBe("MANUAL");
      expect(after?.versionPolicy?.versionSelector).toBe("1.0.0");
      // The approval made at create survives an update that doesn't repeat it.
      expect(Object.keys(after?.approvedCapabilities ?? {})).toEqual(["appconfigdata"]);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(program(updatedProps));
      expect(plan.resources.AppConfig?.action).toBe("noop");
      expect(plan.resources.Profile?.action).toBe("noop");

      // Dropping a setting returns it to the extension's default (45 seconds).
      const reset = yield* stack.deploy(program({ ...updatedProps, settings: undefined }));
      expect(reset.profileEntryId).toBe(created.profileEntryId);
      expect(reset.effectiveSettings.pollInterval).toBe(45);

      yield* stack.destroy();
      const gone = yield* getEntry(created.profileId, created.profileEntryId).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (entry) => entry === undefined,
          times: 10,
        }),
      );
      expect(gone).toBeUndefined();
      expect(yield* getProfile(created.profileId)).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudextensions", "live"],
    timeout: 240_000,
  },
);

// An entry's own execution role overrides the profile's. Set it, then clear
// it, with the entry's settings left as they were.
test.provider(
  "profile entry: set and clear the execution role",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { accountId } = yield* AWSEnvironment.current;

      const program = (withRole: boolean) =>
        Effect.gen(function* () {
          const role = yield* IAM.Role("ExecutionRole", {
            assumeRolePolicyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { AWS: `arn:aws:iam::${accountId}:root` },
                  Action: ["sts:AssumeRole"],
                },
              ],
            },
          });
          const profile = yield* CloudExtensions.Profile("Profile", {});
          const entry = yield* CloudExtensions.ProfileEntry("AppConfig", {
            profileId: profile.profileId,
            extensionId: "aws:appconfig",
            approve: ["appconfigdata"],
            settings: { pollInterval: 20 },
            executionRole: withRole ? role.roleArn : undefined,
          });
          return {
            profileId: profile.profileId.as<string>(),
            profileEntryId: entry.profileEntryId.as<string>(),
            roleArn: role.roleArn.as<string>(),
          };
        });

      const created = yield* stack.deploy(program(true));
      const observed = yield* getEntry(created.profileId, created.profileEntryId);
      expect(observed?.executionRole).toBe(created.roleArn);

      const cleared = yield* stack.deploy(program(false));
      expect(cleared.profileEntryId).toBe(created.profileEntryId);
      const after = yield* getEntry(created.profileId, created.profileEntryId);
      expect(after?.executionRole ?? "").toBe("");
      expect(after?.effectiveSettings?.pollInterval).toBe(20);
      expect(Object.keys(after?.approvedCapabilities ?? {})).toEqual(["appconfigdata"]);

      yield* stack.destroy();
      expect(yield* getProfile(created.profileId)).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudextensions", "live"],
    timeout: 240_000,
  },
);

// An entry is one extension in one profile, so naming another extension
// replaces it: the profile ends up with only the new entry.
test.provider(
  "profile entry: changing the extension replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (extensionId: string, approve: string[]) =>
        Effect.gen(function* () {
          const profile = yield* CloudExtensions.Profile("Profile", {});
          const entry = yield* CloudExtensions.ProfileEntry("Extension", {
            profileId: profile.profileId,
            extensionId,
            approve,
          });
          return {
            profileId: profile.profileId.as<string>(),
            profileEntryId: entry.profileEntryId.as<string>(),
            extensionId: entry.extensionId.as<string>(),
            approvedCapabilities: entry.approvedCapabilities.as<string[]>(),
          };
        });

      const created = yield* stack.deploy(program("aws:appconfig", ["appconfigdata"]));
      expect(created.approvedCapabilities).toEqual(["appconfigdata"]);

      const swapped = yield* stack.deploy(program("aws:parameterstore", ["parameterStoreRead"]));
      expect(swapped.profileId).toBe(created.profileId);
      expect(swapped.profileEntryId).not.toBe(created.profileEntryId);
      expect(swapped.extensionId).toBe("aws:parameterstore");
      expect(swapped.approvedCapabilities).toEqual(["parameterStoreRead"]);
      expect(yield* getEntry(created.profileId, created.profileEntryId)).toBeUndefined();
      const entries = yield* cloudextensions.listProfileEntries
        .items({ profileIdentifier: created.profileId })
        .pipe(
          Stream.runCollect,
          Effect.map((chunk) => Array.from(chunk)),
        );
      expect(entries.map((entry) => entry.extensionId)).toEqual(["aws:parameterstore"]);

      yield* stack.destroy();
      expect(yield* getProfile(created.profileId)).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudextensions", "live"],
    timeout: 240_000,
  },
);
