import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { expectDeployFails, missingName } from "../../lookup.ts";
import { expectLookupConsumers } from "../lookup.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: AWS.providers(),
});

const tags = ["provider:aws", "provider:aws:cloudextensions", "live"];

// The target belongs to another stack, as a lookup's target always should.
const TargetStack = Alchemy.Stack(
  "CloudExtensionsLookupTarget",
  { providers: AWS.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const profile = yield* AWS.CloudExtensions.Profile("lookup-target");
    return {
      profileId: profile.profileId.as<string>(),
      profileName: profile.profileName.as<string>(),
    };
  }),
);

const target = beforeAll(deploy(TargetStack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TargetStack));

test.provider(
  "a profile resolves by id and name, takes an entry, and survives destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { profileId, profileName } = yield* target;
      yield* expectLookupConsumers(
        stack,
        () => ({
          byName: AWS.CloudExtensions.Profile.lookup({ profileName }).profileId,
          byId: AWS.CloudExtensions.Profile.lookup({ profileId }).profileName,
        }),
        { byName: profileId, byId: profileName },
      );

      // An entry added to the looked-up profile goes away with this stack;
      // the profile doesn't.
      const entry = yield* stack.deploy(
        Effect.gen(function* () {
          const profile = AWS.CloudExtensions.Profile.lookup({ profileName });
          const added = yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
            profileId: profile.profileId,
            extensionId: "aws:appconfig",
            approve: ["appconfigdata"],
          });
          return { profileEntryId: added.profileEntryId.as<string>() };
        }),
      );
      expect((yield* cloudextensions.getProfile({ identifier: profileId })).entryCount).toBe(1);
      expect(entry.profileEntryId).toBeTruthy();

      yield* stack.destroy();
      const survivor = yield* cloudextensions.getProfile({ identifier: profileId });
      expect(survivor.name).toBe(profileName);
      expect(survivor.entryCount).toBe(0);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a lookup of a missing profile fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const profileName = missingName(stack.stage);
      yield* expectDeployFails(
        stack.deploy(
          AWS.SSM.Parameter("missing-profile", {
            value: AWS.CloudExtensions.Profile.lookup({ profileName }).profileId,
          }),
        ),
        ["LookupNotFoundError"],
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
