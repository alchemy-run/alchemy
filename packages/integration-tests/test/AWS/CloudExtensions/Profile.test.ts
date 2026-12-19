import * as AWS from "@alchemy.run/aws";
import * as CloudExtensions from "@alchemy.run/aws/CloudExtensions";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import * as IAM from "@alchemy.run/aws/IAM";
import * as SecretsManager from "@alchemy.run/aws/SecretsManager";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import type { InputProps } from "alchemy/Input";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const getProfile = (identifier: string) =>
  cloudextensions
    .getProfile({ identifier })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)));

const waitUntilProfileGone = (identifier: string) =>
  getProfile(identifier).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (profile) => profile === undefined,
      times: 10,
    }),
  );

const authenticationOf = (profile: cloudextensions.GetProfileOutput | undefined) =>
  profile?.extensionDefaults?.interfaceDefaults?.http?.authentication;

// A profile's whole lifecycle: create with the default authentication, change
// the description and authentication in place, switch to a generated extension
// key that a redeploy must not rotate, rename, then destroy.
test.provider(
  "profile: create, update description and authentication, rename, and destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: CloudExtensions.ProfileProps) =>
        Effect.gen(function* () {
          const profile = yield* CloudExtensions.Profile("Profile", props);
          return {
            profileId: profile.profileId.as<string>(),
            profileName: profile.profileName.as<string>(),
            profileArn: profile.profileArn.as<string>(),
            authentication: profile.authentication.as<string>(),
            accessKeyId: profile.accessKeyId.as<string | undefined>(),
            secretKey: profile.secretKey.as<Redacted.Redacted<string> | undefined>(),
          };
        });

      // Create — runtime credentials are the default authentication.
      const created = yield* stack.deploy(
        program({ description: "v1 description", tags: { team: "platform" } }),
      );
      expect(created.profileId).toBeTruthy();
      expect(created.authentication).toBe("runtimeCredentials");
      expect(created.accessKeyId).toBeUndefined();

      const observed = yield* getProfile(created.profileId);
      expect(observed?.name).toBe(created.profileName);
      expect(observed?.arn).toBe(created.profileArn);
      expect(observed?.description).toBe("v1 description");
      expect(authenticationOf(observed)?.none).not.toBe(true);
      expect(authenticationOf(observed)?.extensionKey).toBeUndefined();
      const tags = yield* cloudextensions.listTagsForResource({ resourceArn: created.profileArn });
      expect(tags.tags?.["alchemy::id"]).toBe("Profile");
      expect(tags.tags?.team).toBe("platform");

      // Update the description, turn authentication off, and swap the tag.
      const unauthenticated = yield* stack.deploy(
        program({
          description: "v2 description",
          authentication: "none",
          tags: { owner: "checkout" },
        }),
      );
      expect(unauthenticated.profileId).toBe(created.profileId);
      expect(unauthenticated.authentication).toBe("none");
      const afterNone = yield* getProfile(created.profileId);
      expect(afterNone?.description).toBe("v2 description");
      expect(authenticationOf(afterNone)?.none).toBe(true);
      const tagsAfter = yield* cloudextensions.listTagsForResource({
        resourceArn: created.profileArn,
      });
      expect(tagsAfter.tags?.owner).toBe("checkout");
      expect(tagsAfter.tags?.team).toBeUndefined();
      expect(tagsAfter.tags?.["alchemy::id"]).toBe("Profile");

      // Clear the description and switch to a generated extension key. The
      // secret is returned once and kept in the attributes.
      const keyed = yield* stack.deploy(program({ authentication: { extensionKey: {} } }));
      expect(keyed.profileId).toBe(created.profileId);
      expect(keyed.authentication).toBe("extensionKey");
      expect(keyed.accessKeyId).toMatch(/^CXEK/);
      expect(keyed.secretKey).toBeDefined();
      expect(Redacted.value(keyed.secretKey!)).not.toMatch(/^\*+$/);
      const afterKey = yield* getProfile(created.profileId);
      expect(afterKey?.description ?? "").toBe("");
      expect(authenticationOf(afterKey)?.extensionKey?.accessKeyId).toBe(keyed.accessKeyId);

      // An unchanged redeploy is a no-op and never rotates the key.
      const plan = yield* stack.plan(program({ authentication: { extensionKey: {} } }));
      expect(plan.resources.Profile?.action).toBe("noop");
      const again = yield* stack.deploy(program({ authentication: { extensionKey: {} } }));
      expect(again.accessKeyId).toBe(keyed.accessKeyId);
      expect(Redacted.value(again.secretKey!)).toBe(Redacted.value(keyed.secretKey!));

      // Rename in place — the id is stable. Back to runtime credentials.
      // Names are capped at 32 characters, so the new one reuses the old.
      const renamedTo = `rn${created.profileName.slice(0, 30).replace(/-$/, "")}`;
      const renamed = yield* stack.deploy(program({ profileName: renamedTo }));
      expect(renamed.profileId).toBe(created.profileId);
      expect(renamed.profileName).toBe(renamedTo);
      expect(renamed.authentication).toBe("runtimeCredentials");
      expect(renamed.accessKeyId).toBeUndefined();
      expect(renamed.secretKey).toBeUndefined();
      const afterRename = yield* getProfile(created.profileId);
      expect(afterRename?.name).toBe(renamedTo);
      expect(authenticationOf(afterRename)?.extensionKey).toBeUndefined();
      expect(authenticationOf(afterRename)?.none).not.toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilProfileGone(created.profileId)).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudextensions", "live"],
    timeout: 240_000,
  },
);

// The execution role and the two declared sources of an extension key: a
// Secrets Manager reference and a literal. Each aspect changes on its own
// while its neighbor stays as it was.
test.provider(
  "profile: execution role, and an extension key from a secret or a literal",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { accountId } = yield* AWSEnvironment.current;

      const program = (
        props: (deps: {
          roleArn: Output.Output<string>;
          secretArn: Output.Output<string>;
        }) => InputProps<CloudExtensions.ProfileProps>,
      ) =>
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
          const secret = yield* SecretsManager.Secret("ExtensionKey", {
            secretString: Redacted.make("alchemy-test-extension-key-1"),
          });
          const profile = yield* CloudExtensions.Profile(
            "Profile",
            props({ roleArn: role.roleArn, secretArn: secret.secretArn }),
          );
          return {
            profileId: profile.profileId.as<string>(),
            roleArn: role.roleArn.as<string>(),
            secretArn: secret.secretArn.as<string>(),
            executionRole: profile.executionRole.as<string | undefined>(),
            accessKeyId: profile.accessKeyId.as<string | undefined>(),
            secretKey: profile.secretKey.as<Redacted.Redacted<string> | undefined>(),
          };
        });

      // Create with a role and a key read from Secrets Manager.
      const referenced = yield* stack.deploy(
        program(({ roleArn, secretArn }) => ({
          executionRole: roleArn,
          authentication: { extensionKey: { secretKey: { reference: secretArn } } },
        })),
      );
      expect(referenced.executionRole).toBe(referenced.roleArn);
      expect(referenced.accessKeyId).toMatch(/^CXEK/);
      // Only a generated secret is kept in the attributes.
      expect(referenced.secretKey).toBeUndefined();
      const observed = yield* getProfile(referenced.profileId);
      expect(observed?.extensionDefaults?.executionRole).toBe(referenced.roleArn);
      expect(authenticationOf(observed)?.extensionKey?.secretKey?.reference).toBe(
        referenced.secretArn,
      );

      // Swap the reference for a literal — the role is left alone.
      const literal = (value: string) =>
        program(({ roleArn }) => ({
          executionRole: roleArn,
          authentication: {
            extensionKey: { secretKey: { literal: Redacted.make(value) } },
          },
        }));
      const withLiteral = yield* stack.deploy(literal("alchemy-literal-key-0001"));
      expect(withLiteral.profileId).toBe(referenced.profileId);
      expect(withLiteral.accessKeyId).toBe(referenced.accessKeyId);
      expect(withLiteral.secretKey).toBeUndefined();
      const afterLiteral = yield* getProfile(referenced.profileId);
      expect(afterLiteral?.extensionDefaults?.executionRole).toBe(referenced.roleArn);
      expect(authenticationOf(afterLiteral)?.extensionKey?.secretKey?.reference).toBeUndefined();
      expect(authenticationOf(afterLiteral)?.extensionKey?.secretKey?.literal).toBeDefined();

      // The same literal plans nothing; a new one updates in place.
      const plan = yield* stack.plan(literal("alchemy-literal-key-0001"));
      expect(plan.resources.Profile?.action).toBe("noop");
      const rotated = yield* stack.plan(literal("alchemy-literal-key-0002"));
      expect(rotated.resources.Profile?.action).toBe("update");

      // Clear the role — the extension key is left alone.
      const withoutRole = yield* stack.deploy(
        program(() => ({
          authentication: {
            extensionKey: {
              secretKey: { literal: Redacted.make("alchemy-literal-key-0001") },
            },
          },
        })),
      );
      expect(withoutRole.executionRole).toBeUndefined();
      expect(withoutRole.accessKeyId).toBe(referenced.accessKeyId);
      const afterClear = yield* getProfile(referenced.profileId);
      expect(afterClear?.extensionDefaults?.executionRole ?? "").toBe("");
      expect(authenticationOf(afterClear)?.extensionKey?.accessKeyId).toBe(referenced.accessKeyId);

      yield* stack.destroy();
      expect(yield* waitUntilProfileGone(referenced.profileId)).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudextensions", "live"],
    timeout: 240_000,
  },
);
