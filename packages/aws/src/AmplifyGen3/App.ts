import * as amplifygen3 from "@distilled.cloud/aws/amplifygen3";
import * as iam from "@distilled.cloud/aws/iam";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import {
  createInternalTags,
  createTagsList,
  diffTags,
  hasAlchemyTags,
  tagRecord,
} from "alchemy/Tags";
import * as Effect from "effect/Effect";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";

/**
 * How much of an environment's IAM role its builds and server code may use.
 * `SCOPED` narrows each session to what the environment's connected
 * integrations need; `FULL` grants everything the role allows.
 */
export type PermissionMode = "SCOPED" | "FULL";

/**
 * Settings for one of the two environments every app has.
 */
export interface AppEnvironmentProps {
  /**
   * ARN of the IAM role the environment's builds and server code run as. It
   * must trust the `amplifygen3.amazonaws.com` service principal.
   *
   * If omitted, the app creates and owns a role that only this environment
   * can assume, with no permissions.
   */
  roleArn?: string;
  /**
   * How much of the role the environment may use.
   * @default "SCOPED"
   */
  permissionMode?: PermissionMode;
}

/**
 * How Amplify builds the app.
 */
export interface AppBuildProps {
  /** Command that installs dependencies, e.g. `"npm ci"`. */
  installCommand: string;
  /** Command that builds the app, e.g. `"npm run build"`. */
  buildCommand: string;
  /** Directory the build writes its output to, e.g. `"dist"`. */
  outputDirectory: string;
  /** Directory of the app inside the source, for a monorepo. */
  rootDirectory?: string;
}

export interface AppProps {
  /**
   * Name of the app, unique in the account and region: 1-40 lowercase
   * letters, digits and hyphens. Changing it replaces the app. If omitted, a
   * unique name is generated.
   */
  name?: string;
  /**
   * Build settings shared by every environment. If omitted, Amplify uses
   * the settings each deployment brings.
   */
  build?: AppBuildProps;
  /**
   * Settings for the `production` environment.
   */
  production?: AppEnvironmentProps;
  /**
   * Settings for the `preview` environment.
   */
  preview?: AppEnvironmentProps;
  /**
   * User-defined tags to apply to the app.
   */
  tags?: Record<string, string>;
}

export interface App extends Resource<
  "AWS.AmplifyGen3.App",
  AppProps,
  {
    /** Name of the app. */
    appName: string;
    /** ARN of the app. */
    appArn: string;
    /** ARN of the `production` environment. */
    productionEnvironmentArn: string;
    /** ARN of the IAM role the `production` environment runs as. */
    productionRoleArn: string;
    /** Name of the `production` role when the app created it. */
    productionRoleName: string | undefined;
    /** ARN of the `preview` environment. */
    previewEnvironmentArn: string;
    /** ARN of the IAM role the `preview` environment runs as. */
    previewRoleArn: string;
    /** Name of the `preview` role when the app created it. */
    previewRoleName: string | undefined;
    /** Tags on the app, including Alchemy's own. */
    tags: Record<string, string>;
  },
  never,
  Providers,
  AppLookup
> {}

/**
 * Props for {@link App.lookup}: find an app this stack doesn't manage, in the
 * ambient account and region.
 */
export interface AppLookup {
  /** The name of the existing app. */
  appName: string;
}

/**
 * An AWS Amplify Gen 3 app: the top-level resource that holds a web app's
 * environments, deployments, integrations and domains.
 *
 * Every app has exactly two built-in environments, `production` and
 * `preview`. Amplify creates them with the app and they can't be removed, so
 * this resource configures both.
 *
 * ### Creating an app
 * **Example:** An app with generated roles
 * ```typescript
 * const app = yield* AWS.AmplifyGen3.App("Site", {});
 * ```
 *
 * **Example:** Build settings
 * ```typescript
 * const app = yield* AWS.AmplifyGen3.App("Site", {
 *   build: {
 *     installCommand: "npm ci",
 *     buildCommand: "npm run build",
 *     outputDirectory: "dist",
 *   },
 * });
 * ```
 *
 * ### Environment roles
 * Each environment runs its builds and server code as an IAM role. Left
 * out, the app creates one role per environment that only that environment
 * can assume, with no permissions. To give an environment access to AWS
 * resources, bring a role that carries them.
 *
 * **Example:** Give production read access to S3
 * ```typescript
 * const role = yield* AWS.IAM.Role("SiteProductionRole", {
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "amplifygen3.amazonaws.com" },
 *         Action: ["sts:AssumeRole"],
 *       },
 *     ],
 *   },
 *   managedPolicyArns: ["arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess"],
 * });
 *
 * const app = yield* AWS.AmplifyGen3.App("Site", {
 *   production: { roleArn: role.roleArn, permissionMode: "FULL" },
 * });
 * ```
 *
 * ### Looking up an existing app
 * `App.lookup` references an app Alchemy doesn't manage (created in the
 * console or by the `aws amplifygen3` CLI), found by name. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing app
 * ```typescript
 * const existing = AWS.AmplifyGen3.App.lookup({ appName: "my-site" });
 * ```
 *
 * @resource
 */
export const App = Resource<App>("AWS.AmplifyGen3.App");

const ENVIRONMENTS = ["production", "preview"] as const;
type DefaultEnvironment = (typeof ENVIRONMENTS)[number];

export const AppProvider = () =>
  Provider.effect(
    App,
    Effect.gen(function* () {
      const toName = (id: string, props: { name?: string } = {}) =>
        props.name
          ? Effect.succeed(props.name)
          : createPhysicalName({ id, maxLength: 40, lowercase: true });

      // `${appName}-${environment}` is at most 51 characters, inside IAM's 64.
      const managedRoleName = (appName: string, environment: DefaultEnvironment) =>
        `${appName}-${environment}`;

      const observe = (appName: string) =>
        amplifygen3
          .getApp({ AppName: appName })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));

      const observeEnvironment = (appName: string, environment: DefaultEnvironment) =>
        amplifygen3.getEnvironment({ AppName: appName, EnvironmentName: environment });

      const observeTags = (appArn: string) =>
        amplifygen3
          .listTagsForResource({ resourceArn: appArn })
          .pipe(Effect.map((r) => tagRecord(r.Tags)));

      const roleNameOf = (roleArn: string) => roleArn.slice(roleArn.lastIndexOf("/") + 1);

      const readAttributes = Effect.fn(function* (app: amplifygen3.GetAppResponse) {
        const [production, preview, tags] = yield* Effect.all([
          observeEnvironment(app.AppName, "production"),
          observeEnvironment(app.AppName, "preview"),
          observeTags(app.AppArn),
        ]);
        const managed = (environment: DefaultEnvironment, roleArn: string) =>
          roleNameOf(roleArn) === managedRoleName(app.AppName, environment)
            ? roleNameOf(roleArn)
            : undefined;
        return {
          appName: app.AppName,
          appArn: app.AppArn,
          productionEnvironmentArn: production.EnvironmentArn,
          productionRoleArn: production.EnvironmentRoleArn,
          productionRoleName: managed("production", production.EnvironmentRoleArn),
          previewEnvironmentArn: preview.EnvironmentArn,
          previewRoleArn: preview.EnvironmentRoleArn,
          previewRoleName: managed("preview", preview.EnvironmentRoleArn),
          tags,
        };
      });

      // The role an environment runs as when the user supplies none: only this
      // one environment of this one app, in this account, may assume it.
      const ensureManagedRole = Effect.fn(function* (
        id: string,
        appName: string,
        environment: DefaultEnvironment,
      ) {
        const { accountId, region, partition } = yield* AWSEnvironment.current;
        const roleName = managedRoleName(appName, environment);
        const existing = yield* iam
          .getRole({ RoleName: roleName })
          .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.undefined));
        if (existing) return existing.Role.Arn;
        const created = yield* iam
          .createRole({
            RoleName: roleName,
            Description: `Role of the ${environment} environment of the Amplify app ${appName}`,
            AssumeRolePolicyDocument: JSON.stringify({
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "amplifygen3.amazonaws.com" },
                  Action: "sts:AssumeRole",
                  Condition: {
                    StringEquals: { "aws:SourceAccount": accountId },
                    ArnEquals: {
                      "aws:SourceArn": `arn:${partition}:amplifygen3:${region}:${accountId}:app/${appName}/environment/${environment}`,
                    },
                  },
                },
              ],
            }),
            Tags: createTagsList(yield* createInternalTags(id)),
          })
          .pipe(
            Effect.catchTag("EntityAlreadyExistsException", () =>
              iam.getRole({ RoleName: roleName }),
            ),
          );
        return created.Role.Arn;
      });

      const deleteManagedRole = (roleName: string) =>
        iam
          .deleteRole({ RoleName: roleName })
          .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));

      const buildConfigOf = (build: AppBuildProps | undefined) =>
        build
          ? {
              InstallCommand: build.installCommand,
              BuildCommand: build.buildCommand,
              RootDirectory: build.rootDirectory,
              OutputDirectory: build.outputDirectory,
            }
          : undefined;

      return {
        stables: ["appName", "appArn", "productionEnvironmentArn", "previewEnvironmentArn"],
        lookup: Effect.fn(function* ({ appName }) {
          const app = yield* observe(appName);
          return app ? yield* readAttributes(app) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const app = yield* observe(output?.appName ?? (yield* toName(id, olds)));
          if (!app) return undefined;
          const attrs = yield* readAttributes(app);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return undefined;
          const oldName = output?.appName ?? (yield* toName(id, olds));
          // A generated name belongs to the resource: only an explicit name
          // that differs replaces the app.
          if (news.name !== undefined && news.name !== oldName) {
            return { action: "replace" } as const;
          }
          if (news.name === undefined && olds?.name !== undefined) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const appName = output?.appName ?? (yield* toName(id, news));
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          const roleArns = {
            production:
              news.production?.roleArn ?? (yield* ensureManagedRole(id, appName, "production")),
            preview: news.preview?.roleArn ?? (yield* ensureManagedRole(id, appName, "preview")),
          };
          const permissionModes = {
            production: news.production?.permissionMode ?? "SCOPED",
            preview: news.preview?.permissionMode ?? "SCOPED",
          };

          // Observe, then ensure.
          let app = yield* observe(appName);
          if (!app) {
            yield* amplifygen3
              .createApp({
                AppName: appName,
                Web: news.build ? { BuildConfig: buildConfigOf(news.build) } : undefined,
                DefaultEnvironmentsConfiguration: [
                  {
                    EnvironmentType: "PRODUCTION",
                    EnvironmentPermissionsConfig: {
                      ExecutionRoleArn: roleArns.production,
                      PermissionMode: permissionModes.production,
                    },
                  },
                  {
                    EnvironmentType: "PREVIEW",
                    EnvironmentPermissionsConfig: {
                      ExecutionRoleArn: roleArns.preview,
                      PermissionMode: permissionModes.preview,
                    },
                  },
                ],
                Tags: desiredTags,
              })
              .pipe(
                // A peer reconciler, or an earlier attempt whose response
                // was lost, created it: read it below.
                Effect.catchTag("ConflictException", () => Effect.void),
                // Without an app, nothing records the roles made above.
                Effect.tapError(() =>
                  Effect.forEach(
                    ENVIRONMENTS.filter((environment) => news[environment]?.roleArn === undefined),
                    (environment) =>
                      deleteManagedRole(managedRoleName(appName, environment)).pipe(Effect.ignore),
                  ),
                ),
              );
            app = yield* amplifygen3.getApp({ AppName: appName });
          }

          // Sync build settings: only the commands the user set are compared,
          // because Amplify fills the rest in from the framework it detects.
          const desiredBuild = buildConfigOf(news.build);
          if (desiredBuild) {
            const observed = app.Web?.BuildConfig;
            const drifted = (Object.keys(desiredBuild) as (keyof typeof desiredBuild)[]).some(
              (key) => desiredBuild[key] !== undefined && desiredBuild[key] !== observed?.[key],
            );
            if (drifted) {
              yield* amplifygen3.updateApp({
                AppName: appName,
                Web: { BuildConfig: desiredBuild },
              });
            }
          }

          // Sync each environment's role and permission mode.
          for (const environment of ENVIRONMENTS) {
            const observed = yield* observeEnvironment(appName, environment);
            if (
              observed.EnvironmentRoleArn !== roleArns[environment] ||
              (observed.EnvironmentRolePermissionMode ?? "SCOPED") !== permissionModes[environment]
            ) {
              yield* amplifygen3.updateEnvironment({
                AppName: appName,
                EnvironmentName: environment,
                EnvironmentRoleArn: roleArns[environment],
                EnvironmentRolePermissionMode: permissionModes[environment],
              });
            }
            // A role this app created and the user has since replaced.
            if (news[environment]?.roleArn !== undefined) {
              yield* deleteManagedRole(managedRoleName(appName, environment));
            }
          }

          // Sync tags against what the app carries now.
          const { removed, upsert } = diffTags(yield* observeTags(app.AppArn), desiredTags);
          if (upsert.length > 0) {
            yield* amplifygen3.tagResource({
              resourceArn: app.AppArn,
              Tags: Object.fromEntries(upsert.map((t) => [t.Key, t.Value])),
            });
          }
          if (removed.length > 0) {
            yield* amplifygen3.untagResource({ resourceArn: app.AppArn, TagKeys: removed });
          }

          yield* session.note(app.AppArn);
          return yield* readAttributes(app);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* amplifygen3
            .deleteApp({ AppName: output.appName })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          for (const environment of ENVIRONMENTS) {
            yield* deleteManagedRole(managedRoleName(output.appName, environment));
          }
        }),
      };
    }),
  );
