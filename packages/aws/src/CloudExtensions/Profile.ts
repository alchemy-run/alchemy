import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { readCloudExtensionsTags, syncCloudExtensionsTags } from "./internal.ts";

/**
 * The secret half of a profile's extension key.
 */
export type ExtensionSecretKey =
  | {
      /**
       * The secret itself: 16 to 36 letters, numbers and hyphens. AWS
       * recommends a literal key only for testing.
       */
      literal: Redacted.Redacted<string>;
    }
  | {
      /**
       * ARN of a Secrets Manager secret holding the key as a plain string.
       * The profile's execution role (or the runtime's own role when there is
       * none) needs `secretsmanager:GetSecretValue` on it.
       */
      reference: string;
    };

/**
 * How clients identify themselves when they call an extension on the
 * runtime's local endpoint.
 *
 * - `"runtimeCredentials"` — clients sign each request with SigV4 using the
 *   credentials the runtime has (a Lambda function's role).
 * - `"none"` — the endpoint accepts unsigned requests from any process that
 *   can reach it.
 * - `{ extensionKey }` — clients sign with the profile's own access key. Leave
 *   `secretKey` out and Cloud Extensions generates one, returned once and kept
 *   in the `secretKey` attribute.
 */
export type ProfileAuthentication =
  | "runtimeCredentials"
  | "none"
  | {
      extensionKey: {
        /**
         * The secret key. If omitted, Cloud Extensions generates one.
         */
        secretKey?: ExtensionSecretKey;
      };
    };

export interface ProfileProps {
  /**
   * Name of the profile, unique within the account and region: lowercase
   * letters and digits in groups joined by single `-` or `_`, starting with a
   * letter, 2 to 32 characters. If omitted, a deterministic physical name
   * is generated. A profile is renamed in place.
   */
  profileName?: string;
  /**
   * Description of the profile, up to 256 characters.
   */
  description?: string;
  /**
   * ARN of the IAM role every extension in the profile assumes when it calls
   * an AWS service, unless its profile entry sets its own. The role's trust
   * policy must allow the role the runtime runs as (a Lambda function's role)
   * to assume it. If omitted, extensions call AWS with the runtime's own
   * credentials.
   */
  executionRole?: string;
  /**
   * How clients authenticate to the runtime's local endpoint.
   * @default "runtimeCredentials"
   */
  authentication?: ProfileAuthentication;
  /**
   * User-defined tags for the profile.
   */
  tags?: Record<string, string>;
}

export interface Profile extends Resource<
  "AWS.CloudExtensions.Profile",
  ProfileProps,
  {
    /** The generated id of the profile. */
    profileId: string;
    /** The name of the profile. */
    profileName: string;
    /** The ARN of the profile. */
    profileArn: string;
    /** The execution role extensions in the profile assume by default. */
    executionRole: string | undefined;
    /** How clients authenticate to the runtime's local endpoint. */
    authentication: "runtimeCredentials" | "none" | "extensionKey";
    /**
     * The access key id of the profile's extension key (starts with `CXEK`).
     * Only set when `authentication` is an extension key.
     */
    accessKeyId: string | undefined;
    /**
     * The secret key Cloud Extensions generated for the extension key. Only
     * set when the key was generated; Cloud Extensions returns it once.
     */
    secretKey: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers,
  ProfileLookup
> {}

/**
 * Props for {@link Profile.lookup}: find a profile this stack doesn't manage,
 * in the ambient account and region.
 */
export type ProfileLookup =
  | {
      /** The id of the existing profile. */
      profileId: string;
    }
  | {
      /** The name of the existing profile. */
      profileName: string;
    };

/**
 * An AWS Systems Manager Cloud Extensions profile: the set of extensions one
 * Cloud Extensions runtime loads, with the execution role and authentication
 * they share.
 *
 * A runtime (a Lambda layer, or a container sidecar) loads exactly one
 * profile, named by its `AWS_CLOUDEXTENSIONS_PROFILE` environment variable,
 * and serves the profile's extensions to the application on localhost. Add
 * extensions to a profile with `CloudExtensions.ProfileEntry`.
 *
 * ### Creating a Profile
 * **Example:** Basic Profile
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   description: "Extensions for the checkout service",
 * });
 * ```
 *
 * **Example:** Named Profile with Tags
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   profileName: "checkout",
 *   tags: { team: "platform" },
 * });
 * ```
 *
 * ### Execution Role
 * By default an extension calls AWS with the credentials of the runtime, a
 * Lambda function's role. `executionRole` gives every extension in the profile
 * a role of its own to assume instead.
 *
 * **Example:** Extensions assume a dedicated role
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   executionRole: role.roleArn,
 * });
 * ```
 *
 * ### Authentication
 * Clients sign requests to the runtime's local endpoint with the runtime's own
 * credentials unless the profile says otherwise.
 *
 * **Example:** Accept unsigned requests
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   authentication: "none",
 * });
 * ```
 *
 * **Example:** Sign with a generated extension key
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   authentication: { extensionKey: {} },
 * });
 * // profile.accessKeyId, profile.secretKey
 * ```
 *
 * **Example:** Keep the extension key in Secrets Manager
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {
 *   authentication: {
 *     extensionKey: { secretKey: { reference: secret.secretArn } },
 *   },
 * });
 * ```
 *
 * ### Running the Runtime on Lambda
 * `CloudExtensions.LambdaLayer` is the Lambda layer that runs the runtime
 * beside a function's handler. A binding such as `CloudExtensions.GetFlag`
 * names the profile the runtime loads and grants the function's role what the
 * runtime needs.
 *
 * **Example:** Read a feature flag through the AWS AppConfig extension
 * ```typescript
 * export default Api.make(
 *   {
 *     main: import.meta.url,
 *     architecture: "arm64",
 *     layers: [AWS.CloudExtensions.LambdaLayer("arm64")],
 *   },
 *   Effect.gen(function* () {
 *     const profile = yield* AWS.CloudExtensions.Profile("Extensions", {});
 *     yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *       profileId: profile.profileId,
 *       extensionId: "aws:appconfig",
 *       approve: ["appconfigdata"],
 *     });
 *
 *     const getFlag = yield* AWS.CloudExtensions.GetFlag(profile, app, env, flags);
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { enabled } = yield* getFlag({ flag: "banner" }).pipe(Effect.orDie);
 *         return HttpServerResponse.text(enabled ? "on" : "off");
 *       }),
 *     };
 *   }).pipe(Effect.provide(AWS.CloudExtensions.GetFlagHttp)),
 * );
 * ```
 *
 * ### Looking up an existing profile
 * `Profile.lookup` references a profile Alchemy doesn't manage (created in the
 * console or by another stack), found by `profileId` or `profileName`. It is
 * read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Add an extension to an existing profile
 * ```typescript
 * const profile = AWS.CloudExtensions.Profile.lookup({ profileName: "checkout" });
 *
 * yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *   profileId: profile.profileId,
 *   extensionId: "aws:appconfig",
 *   approve: ["appconfigdata"],
 * });
 * ```
 *
 * @resource
 */
export const Profile = Resource<Profile>("AWS.CloudExtensions.Profile");

type AuthenticationKind = "runtimeCredentials" | "none" | "extensionKey";

const kindOf = (authentication: ProfileAuthentication | undefined): AuthenticationKind =>
  authentication === undefined
    ? "runtimeCredentials"
    : typeof authentication === "string"
      ? authentication
      : "extensionKey";

const secretKeyOf = (
  authentication: ProfileAuthentication | undefined,
): ExtensionSecretKey | undefined =>
  typeof authentication === "object" ? authentication.extensionKey.secretKey : undefined;

const observedAuthentication = (
  profile: cloudextensions.GetProfileOutput,
): cloudextensions.Authentication | undefined =>
  profile.extensionDefaults?.interfaceDefaults?.http?.authentication;

const observedKindOf = (profile: cloudextensions.GetProfileOutput): AuthenticationKind => {
  const authentication = observedAuthentication(profile);
  if (authentication?.extensionKey !== undefined) return "extensionKey";
  return authentication?.none === true ? "none" : "runtimeCredentials";
};

const toWireAuthentication = (
  authentication: ProfileAuthentication | undefined,
): cloudextensions.Authentication => {
  const kind = kindOf(authentication);
  if (kind === "none") return { none: true };
  if (kind === "runtimeCredentials") return { runtimeCredentials: {} };
  const secretKey = secretKeyOf(authentication);
  return { extensionKey: secretKey === undefined ? {} : { secretKey } };
};

/** Whether two declared secret keys name the same secret. */
const sameSecretKey = (a: ExtensionSecretKey | undefined, b: ExtensionSecretKey | undefined) => {
  if (a === undefined || b === undefined) return a === b;
  if ("reference" in a) return "reference" in b && a.reference === b.reference;
  return "literal" in b && Redacted.value(a.literal) === Redacted.value(b.literal);
};

/**
 * Whether the observed authentication already matches the desired one.
 * Cloud Extensions masks a literal or generated secret, so `olds` is the
 * only hint that a literal changed or that a generated key replaced one.
 */
const authenticationInSync = (
  observed: cloudextensions.GetProfileOutput,
  news: ProfileProps,
  olds: ProfileProps | undefined,
) => {
  const kind = kindOf(news.authentication);
  if (observedKindOf(observed) !== kind) return false;
  if (kind !== "extensionKey") return true;
  const desired = secretKeyOf(news.authentication);
  const observedSecret = observedAuthentication(observed)?.extensionKey?.secretKey;
  if (desired !== undefined && "reference" in desired) {
    return observedSecret?.reference === desired.reference;
  }
  if (observedSecret?.reference !== undefined) return false;
  // An adopted profile's literal can't be compared, so it is set again; a
  // generated key is kept, since setting it again would rotate it.
  if (olds === undefined) return desired === undefined;
  return (
    kindOf(olds.authentication) === "extensionKey" &&
    sameSecretKey(secretKeyOf(olds.authentication), desired)
  );
};

/** The secret Cloud Extensions generated, present once in a write's response. */
const generatedSecretOf = (
  profile: cloudextensions.GetProfileOutput,
  news: ProfileProps,
): Redacted.Redacted<string> | undefined => {
  if (kindOf(news.authentication) !== "extensionKey") return undefined;
  if (secretKeyOf(news.authentication) !== undefined) return undefined;
  const literal = observedAuthentication(profile)?.extensionKey?.secretKey?.literal;
  if (literal === undefined) return undefined;
  const redacted = Redacted.isRedacted(literal) ? literal : Redacted.make(literal);
  // Reads return a mask in place of the secret.
  return /^\*+$/.test(Redacted.value(redacted)) ? undefined : redacted;
};

export const ProfileProvider = () =>
  Provider.effect(
    Profile,
    Effect.gen(function* () {
      // A name is lowercase letters and digits in groups joined by single
      // `-` or `_`, starting with a letter, 2 to 32 characters.
      const toName = (id: string, props: Partial<ProfileProps>) =>
        props.profileName
          ? Effect.succeed(props.profileName)
          : createPhysicalName({ id, maxLength: 32, lowercase: true }).pipe(
              Effect.map((name) => {
                const normalized = name.replace(/-+/g, "-").replace(/^-|-$/g, "");
                return /^[a-z][a-z0-9]/.test(normalized)
                  ? normalized
                  : `px${normalized}`.slice(0, 32).replace(/-$/, "");
              }),
            );

      /** Read a profile by id or name. */
      const readProfile = Effect.fn(function* (identifier: string) {
        return yield* cloudextensions
          .getProfile({ identifier })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const toAttrs = (
        profile: cloudextensions.GetProfileOutput,
        secretKey: Redacted.Redacted<string> | undefined,
      ) => {
        const authentication = observedKindOf(profile);
        return {
          profileId: profile.id,
          profileName: profile.name,
          profileArn: profile.arn,
          executionRole: profile.extensionDefaults?.executionRole || undefined,
          authentication,
          accessKeyId:
            authentication === "extensionKey"
              ? observedAuthentication(profile)?.extensionKey?.accessKeyId
              : undefined,
          secretKey: authentication === "extensionKey" ? secretKey : undefined,
        };
      };

      return {
        stables: ["profileId", "profileArn"],

        lookup: Effect.fn(function* (props) {
          const profile = yield* readProfile(
            "profileId" in props ? props.profileId : props.profileName,
          );
          return profile === undefined ? undefined : toAttrs(profile, undefined);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const profile = yield* readProfile(output?.profileId ?? (yield* toName(id, olds ?? {})));
          if (profile === undefined) return undefined;
          const attrs = toAttrs(profile, output?.secretKey);
          const tags = yield* readCloudExtensionsTags(profile.arn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          // An explicit name renames the profile; a generated one never does.
          const name = news.profileName ?? output?.profileName ?? (yield* toName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };
          let secretKey = output?.secretKey;

          // 1. Observe — cloud state is authoritative; output is only a cache.
          let observed = output?.profileId ? yield* readProfile(output.profileId) : undefined;
          if (observed === undefined) {
            observed = yield* readProfile(name);
          }

          // 2. Ensure — create if missing; a concurrent create is a race.
          if (observed === undefined) {
            const created = yield* cloudextensions
              .createProfile({
                name,
                description: news.description,
                extensionDefaults: {
                  executionRole: news.executionRole,
                  interfaceDefaults: {
                    http: { authentication: toWireAuthentication(news.authentication) },
                  },
                },
                tags: desiredTags,
              })
              .pipe(
                Effect.catchTag("ConflictException", (error) =>
                  readProfile(name).pipe(
                    Effect.flatMap((existing) =>
                      existing === undefined ? Effect.fail(error) : Effect.succeed(existing),
                    ),
                  ),
                ),
              );
            secretKey = generatedSecretOf(created, news) ?? secretKey;
            observed = created;
          }

          // 3. Sync — send only the aspects that differ from observed state.
          const renamed = observed.name !== name;
          const descriptionChanged = (observed.description ?? "") !== (news.description ?? "");
          const roleChanged =
            (observed.extensionDefaults?.executionRole ?? "") !== (news.executionRole ?? "");
          const authenticationChanged = !authenticationInSync(observed, news, olds);
          if (renamed || descriptionChanged || roleChanged || authenticationChanged) {
            const updated = yield* cloudextensions.updateProfile({
              identifier: observed.id,
              name: renamed ? name : undefined,
              // An empty string clears the description or the role.
              description: descriptionChanged ? (news.description ?? "") : undefined,
              extensionDefaults:
                roleChanged || authenticationChanged
                  ? {
                      executionRole: roleChanged ? (news.executionRole ?? "") : undefined,
                      interfaceDefaults: authenticationChanged
                        ? { http: { authentication: toWireAuthentication(news.authentication) } }
                        : undefined,
                    }
                  : undefined,
            });
            if (authenticationChanged) {
              secretKey = generatedSecretOf(updated, news);
            }
            observed = updated;
          }

          // 3b. Sync tags — diff against OBSERVED cloud tags.
          yield* syncCloudExtensionsTags(observed.arn, desiredTags);

          yield* session.note(observed.name);
          return toAttrs(observed, secretKey);
        }),

        delete: Effect.fn(function* ({ output }) {
          // Deleting a profile also deletes its entries.
          yield* cloudextensions
            .deleteProfile({ identifier: output.profileId })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
        }),

        list: () =>
          cloudextensions.listProfiles.pages({}).pipe(
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk)
                .flatMap((page) => page.items)
                .map((profile) => ({
                  profileId: profile.id,
                  profileName: profile.name,
                  profileArn: profile.arn,
                  executionRole: undefined,
                  authentication: "runtimeCredentials" as const,
                  accessKeyId: undefined,
                  secretKey: undefined,
                })),
            ),
          ),
      };
    }),
  );
