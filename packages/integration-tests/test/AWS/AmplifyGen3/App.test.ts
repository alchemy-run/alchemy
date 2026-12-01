import * as AWS from "@alchemy.run/aws";
import { App } from "@alchemy.run/aws/AmplifyGen3";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as amplifygen3 from "@distilled.cloud/aws/amplifygen3";
import * as iam from "@distilled.cloud/aws/iam";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const findApp = (appName: string) =>
  amplifygen3
    .getApp({ AppName: appName })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)));

const findRole = (roleName: string) =>
  iam
    .getRole({ RoleName: roleName })
    .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.succeed(undefined)));

class AppStillExists extends Data.TaggedError("AppStillExists")<{
  readonly appName: string;
}> {}

const assertAppDeleted = (appName: string) =>
  findApp(appName).pipe(
    Effect.flatMap((app) =>
      app === undefined ? Effect.void : Effect.fail(new AppStillExists({ appName })),
    ),
    Effect.retry({
      while: (e) => e._tag === "AppStillExists",
      schedule: Schedule.spaced("3 seconds"),
      times: 15,
    }),
  );

test.provider(
  "create an app with generated roles, update it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const initial = Effect.gen(function* () {
        return yield* App("TestGen3App", {
          build: {
            installCommand: "npm ci",
            buildCommand: "npm run build",
            outputDirectory: "dist",
          },
          tags: { Environment: "test" },
        });
      });
      const app = yield* stack.deploy(initial);

      expect(app.appArn).toContain(`:app/${app.appName}`);
      expect(app.productionEnvironmentArn).toBe(`${app.appArn}/environment/production`);
      expect(app.previewEnvironmentArn).toBe(`${app.appArn}/environment/preview`);
      expect(app.productionRoleName).toBe(`${app.appName}-production`);
      expect(app.previewRoleName).toBe(`${app.appName}-preview`);

      const live = yield* findApp(app.appName);
      expect(live?.AppArn).toBe(app.appArn);
      expect(live?.Web?.BuildConfig.OutputDirectory).toBe("dist");
      expect(live?.Web?.BuildConfig.BuildCommand).toBe("npm run build");

      const tags = yield* amplifygen3.listTagsForResource({ resourceArn: app.appArn });
      expect(tags.Tags["alchemy::id"]).toBe("TestGen3App");
      expect(tags.Tags.Environment).toBe("test");

      const production = yield* amplifygen3.getEnvironment({
        AppName: app.appName,
        EnvironmentName: "production",
      });
      expect(production.EnvironmentRoleArn).toBe(app.productionRoleArn);
      expect(production.EnvironmentRolePermissionMode ?? "SCOPED").toBe("SCOPED");
      expect((yield* findRole(app.productionRoleName!))?.Role.Arn).toBe(app.productionRoleArn);

      // Redeploying the same program changes nothing.
      expect((yield* stack.plan(initial)).resources.TestGen3App?.action).toBe("noop");

      // Update the build, the preview permission mode and the tags in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* App("TestGen3App", {
            build: {
              installCommand: "npm ci",
              buildCommand: "npm run build:prod",
              outputDirectory: "dist",
            },
            preview: { permissionMode: "FULL" },
            tags: { Environment: "test", Extra: "yes" },
          });
        }),
      );
      expect(updated.appArn).toBe(app.appArn);

      const liveUpdated = yield* findApp(app.appName);
      expect(liveUpdated?.Web?.BuildConfig.BuildCommand).toBe("npm run build:prod");
      expect(liveUpdated?.Web?.BuildConfig.OutputDirectory).toBe("dist");
      const preview = yield* amplifygen3.getEnvironment({
        AppName: app.appName,
        EnvironmentName: "preview",
      });
      expect(preview.EnvironmentRolePermissionMode).toBe("FULL");
      const updatedTags = yield* amplifygen3.listTagsForResource({ resourceArn: app.appArn });
      expect(updatedTags.Tags.Extra).toBe("yes");

      yield* stack.destroy();
      yield* assertAppDeleted(app.appName);
      expect(yield* findRole(app.productionRoleName!)).toBeUndefined();
      expect(yield* findRole(app.previewRoleName!)).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:amplifygen3", "live"], timeout: 180_000 },
);

test.provider(
  "bring a role for one environment, then rename the app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Start with generated roles and no build settings.
      const app = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* App("TestGen3RoleApp", {});
        }),
      );
      expect(app.productionRoleName).toBe(`${app.appName}-production`);
      expect((yield* findApp(app.appName))?.AppArn).toBe(app.appArn);

      // Hand production a role of our own: the generated one goes away.
      const ownRole = (name?: string) =>
        Effect.gen(function* () {
          const role = yield* AWS.IAM.Role("TestGen3OwnRole", {
            assumeRolePolicyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "amplifygen3.amazonaws.com" },
                  Action: ["sts:AssumeRole"],
                },
              ],
            },
          });
          const app = yield* App("TestGen3RoleApp", {
            name,
            production: { roleArn: role.roleArn, permissionMode: "FULL" },
          });
          return { app, roleArn: role.roleArn };
        });
      const owned = yield* stack.deploy(ownRole());
      expect(owned.app.appArn).toBe(app.appArn);
      expect(owned.app.productionRoleArn).toBe(owned.roleArn);
      expect(owned.app.productionRoleName).toBeUndefined();
      expect(owned.app.previewRoleName).toBe(`${app.appName}-preview`);

      const production = yield* amplifygen3.getEnvironment({
        AppName: app.appName,
        EnvironmentName: "production",
      });
      expect(production.EnvironmentRoleArn).toBe(owned.roleArn);
      expect(production.EnvironmentRolePermissionMode).toBe("FULL");
      expect(yield* findRole(`${app.appName}-production`)).toBeUndefined();
      expect((yield* stack.plan(ownRole())).resources.TestGen3RoleApp?.action).toBe("noop");

      // An explicit name replaces the app.
      const name = `gen3-${stack.stage.toLowerCase().replaceAll(/[^a-z0-9]/g, "-")}`.slice(0, 40);
      const renamed = yield* stack.deploy(ownRole(name));
      expect(renamed.app.appName).toBe(name);
      expect((yield* findApp(name))?.AppArn).toBe(renamed.app.appArn);
      yield* assertAppDeleted(app.appName);
      expect(yield* findRole(`${app.appName}-preview`)).toBeUndefined();
      expect((yield* findRole(`${name}-preview`))?.Role.Arn).toBe(renamed.app.previewRoleArn);

      yield* stack.destroy();
      yield* assertAppDeleted(name);
      expect(yield* findRole(`${name}-preview`)).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:amplifygen3", "live"], timeout: 180_000 },
);

test.provider(
  "a rejected create leaves no generated roles behind",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const name = `gen3-bad-${stack.stage.toLowerCase().replaceAll(/[^a-z0-9]/g, "-")}`.slice(
        0,
        40,
      );
      // Amplify refuses an empty install command, after the roles exist.
      const failure = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* App("TestGen3RejectedApp", {
              name,
              build: { installCommand: "", buildCommand: "npm run build", outputDirectory: "dist" },
            });
          }),
        )
        .pipe(Effect.flip);
      expect(String(failure)).toContain("installCommand");

      expect(yield* findApp(name)).toBeUndefined();
      expect(yield* findRole(`${name}-production`)).toBeUndefined();
      expect(yield* findRole(`${name}-preview`)).toBeUndefined();

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:amplifygen3", "live"], timeout: 120_000 },
);
