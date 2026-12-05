import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { readCloudExtensionsTags, syncCloudExtensionsTags } from "./internal.ts";

/**
 * Which releases of an extension a profile entry runs.
 */
export interface ProfileEntryVersionPolicy {
  /**
   * `AUTOMATIC` moves the entry to each new release the selector matches.
   * `MANUAL` keeps the release the selector resolved to until the policy
   * changes.
   */
  updateStrategy?: "AUTOMATIC" | "MANUAL";
  /**
   * A semantic version selector, e.g. `1.x.x` for every release of major
   * version 1, or `1.0.0` for one exact release.
   */
  versionSelector?: string;
}

export interface ProfileEntryProps {
  /**
   * Id (or name) of the profile the extension is added to. Changing it
   * replaces the entry.
   */
  profileId: string;
  /**
   * Id of the extension, e.g. `aws:appconfig`, `aws:parameterstore` or
   * `aws:secretsmanager`. A profile holds one entry per extension. Changing it
   * replaces the entry.
   */
  extensionId: string;
  /**
   * Name of the entry. If omitted, Cloud Extensions names it after the
   * extension.
   */
  profileEntryName?: string;
  /**
   * Description of the entry, up to 256 characters.
   */
  description?: string;
  /**
   * ARN of the IAM role this extension assumes when it calls an AWS service.
   * Overrides the profile's execution role. If neither is set, the extension
   * calls AWS with the runtime's own credentials.
   */
  executionRole?: string;
  /**
   * Which releases of the extension the entry runs.
   */
  versionPolicy?: ProfileEntryVersionPolicy;
  /**
   * Values for the settings the extension declares, keyed by setting id (for
   * `aws:appconfig`: `pollInterval`, `region`, `prefetchList`). The runtime
   * validates them against the extension's setting definitions.
   */
  settings?: Record<string, unknown>;
  /**
   * Paths of the capabilities the extension may use, e.g. `appconfigdata`
   * for `aws:appconfig`. An extension can't use a capability until it is
   * approved, and an entry can't be created without the ones the extension
   * requires. An approval stays until the entry is deleted: removing a path
   * here leaves it approved.
   */
  approve?: string[];
  /**
   * User-defined tags for the entry.
   */
  tags?: Record<string, string>;
}

export interface ProfileEntry extends Resource<
  "AWS.CloudExtensions.ProfileEntry",
  ProfileEntryProps,
  {
    /** The generated id of the entry. */
    profileEntryId: string;
    /** The name of the entry. */
    profileEntryName: string;
    /** The ARN of the entry. */
    profileEntryArn: string;
    /** The id of the profile the entry belongs to. */
    profileId: string;
    /** The id of the extension the entry adds. */
    extensionId: string;
    /** The release the version policy currently resolves to. */
    resolvedVersion: string | undefined;
    /** Paths of the capabilities approved for the extension. */
    approvedCapabilities: string[];
    /** The settings the extension runs with, defaults included. */
    effectiveSettings: Record<string, unknown>;
  },
  never,
  Providers
> {}

/**
 * An AWS Systems Manager Cloud Extensions profile entry: one extension added
 * to a profile, with its settings, its version policy and the capabilities it
 * may use.
 *
 * ### Adding an Extension
 * An extension can use a capability only once the entry approves it. The AWS
 * AppConfig extension declares one, `appconfigdata`, which lets it retrieve
 * deployed configurations.
 *
 * **Example:** Add the AWS AppConfig extension
 * ```typescript
 * const profile = yield* AWS.CloudExtensions.Profile("Extensions", {});
 *
 * yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *   profileId: profile.profileId,
 *   extensionId: "aws:appconfig",
 *   approve: ["appconfigdata"],
 * });
 * ```
 *
 * ### Settings
 * **Example:** Poll AWS AppConfig every 15 seconds
 * ```typescript
 * yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *   profileId: profile.profileId,
 *   extensionId: "aws:appconfig",
 *   approve: ["appconfigdata"],
 *   settings: { pollInterval: 15 },
 * });
 * ```
 *
 * ### Version Policy
 * **Example:** Pin an extension to one release
 * ```typescript
 * yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *   profileId: profile.profileId,
 *   extensionId: "aws:appconfig",
 *   approve: ["appconfigdata"],
 *   versionPolicy: { updateStrategy: "MANUAL", versionSelector: "1.0.0" },
 * });
 * ```
 *
 * ### Execution Role
 * **Example:** Give one extension its own role
 * ```typescript
 * yield* AWS.CloudExtensions.ProfileEntry("AppConfig", {
 *   profileId: profile.profileId,
 *   extensionId: "aws:appconfig",
 *   approve: ["appconfigdata"],
 *   executionRole: role.roleArn,
 * });
 * ```
 *
 * @resource
 */
export const ProfileEntry = Resource<ProfileEntry>("AWS.CloudExtensions.ProfileEntry");

const toAttrs = (entry: cloudextensions.GetProfileEntryOutput) => ({
  profileEntryId: entry.id,
  profileEntryName: entry.name,
  profileEntryArn: entry.arn,
  profileId: entry.profileId,
  extensionId: entry.extensionId,
  resolvedVersion: entry.resolvedVersion,
  approvedCapabilities: Object.keys(entry.approvedCapabilities ?? {}).sort(),
  effectiveSettings: (entry.effectiveSettings ?? {}) as Record<string, unknown>,
});

export const ProfileEntryProvider = () =>
  Provider.effect(
    ProfileEntry,
    Effect.gen(function* () {
      const readEntry = Effect.fn(function* (profileIdentifier: string, identifier: string) {
        return yield* cloudextensions
          .getProfileEntry({ profileIdentifier, identifier })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      /** A profile holds one entry per extension, so the pair is its identity. */
      const findByExtension = Effect.fn(function* (profileIdentifier: string, extensionId: string) {
        const summary = yield* cloudextensions.listProfileEntries.items({ profileIdentifier }).pipe(
          Stream.filter((entry) => entry.extensionId === extensionId),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
          // The profile itself is gone.
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
        return summary === undefined ? undefined : yield* readEntry(profileIdentifier, summary.id);
      });

      return {
        stables: ["profileEntryId", "profileEntryArn", "profileId", "extensionId"],

        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news) || olds === undefined) return undefined;
          if (olds.profileId !== news.profileId || olds.extensionId !== news.extensionId) {
            return { action: "replace" } as const;
          }
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const profileId = output?.profileId ?? olds?.profileId;
          if (profileId === undefined) return undefined;
          const entry = output?.profileEntryId
            ? yield* readEntry(profileId, output.profileEntryId)
            : olds?.extensionId !== undefined
              ? yield* findByExtension(profileId, olds.extensionId)
              : undefined;
          if (entry === undefined) return undefined;
          const tags = yield* readCloudExtensionsTags(entry.arn);
          return (yield* hasAlchemyTags(id, tags)) ? toAttrs(entry) : Unowned(toAttrs(entry));
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };

          // 1. Observe — cloud state is authoritative; output is only a cache.
          let observed = output?.profileEntryId
            ? yield* readEntry(news.profileId, output.profileEntryId)
            : undefined;
          if (observed === undefined) {
            observed = yield* findByExtension(news.profileId, news.extensionId);
          }

          // 2. Ensure — create if missing; a concurrent create is a race.
          if (observed === undefined) {
            observed = yield* cloudextensions
              .createProfileEntry({
                profileIdentifier: news.profileId,
                extensionIdentifier: news.extensionId,
                name: news.profileEntryName,
                description: news.description,
                executionRole: news.executionRole,
                versionPolicy: news.versionPolicy,
                settings: news.settings,
                approve: news.approve?.length ? news.approve : undefined,
                tags: desiredTags,
              })
              .pipe(
                Effect.catchTag("ConflictException", (error) =>
                  findByExtension(news.profileId, news.extensionId).pipe(
                    Effect.flatMap((existing) =>
                      existing === undefined ? Effect.fail(error) : Effect.succeed(existing),
                    ),
                  ),
                ),
              );
          }

          // 3. Sync — send only the aspects that differ from observed state.
          const renamed =
            news.profileEntryName !== undefined && observed.name !== news.profileEntryName;
          const descriptionChanged = (observed.description ?? "") !== (news.description ?? "");
          const roleChanged = (observed.executionRole ?? "") !== (news.executionRole ?? "");
          const versionPolicyChanged =
            news.versionPolicy !== undefined &&
            ((news.versionPolicy.updateStrategy !== undefined &&
              news.versionPolicy.updateStrategy !== observed.versionPolicy?.updateStrategy) ||
              (news.versionPolicy.versionSelector !== undefined &&
                news.versionPolicy.versionSelector !== observed.versionPolicy?.versionSelector));
          // Observed settings include the extension's defaults, so a declared
          // value is compared key by key; a key that was dropped only shows
          // against the previous props. An update merges settings by key, so
          // a dropped key is sent as `null` to return it to its default.
          const effective = (observed.effectiveSettings ?? {}) as Record<string, unknown>;
          const settingsChanged =
            Object.entries(news.settings ?? {}).some(
              ([key, value]) => !deepEqual(effective[key], value),
            ) ||
            (olds !== undefined && !deepEqual(olds.settings ?? {}, news.settings ?? {}));
          const approved = observed.approvedCapabilities ?? {};
          const approve = (news.approve ?? []).filter((path) => !(path in approved));

          if (
            renamed ||
            descriptionChanged ||
            roleChanged ||
            versionPolicyChanged ||
            settingsChanged ||
            approve.length > 0
          ) {
            observed = yield* cloudextensions.updateProfileEntry({
              profileIdentifier: news.profileId,
              identifier: observed.id,
              name: renamed ? news.profileEntryName : undefined,
              // An empty string clears the description or the role.
              description: descriptionChanged ? (news.description ?? "") : undefined,
              executionRole: roleChanged ? (news.executionRole ?? "") : undefined,
              versionPolicy: versionPolicyChanged ? news.versionPolicy : undefined,
              settings: settingsChanged
                ? {
                    ...Object.fromEntries(
                      Object.keys(olds?.settings ?? {}).map((key) => [key, null]),
                    ),
                    ...news.settings,
                  }
                : undefined,
              approve: approve.length > 0 ? approve : undefined,
            });
          }

          // 3b. Sync tags — diff against OBSERVED cloud tags.
          yield* syncCloudExtensionsTags(observed.arn, desiredTags);

          yield* session.note(`${observed.profileName}/${observed.name}`);
          return toAttrs(observed);
        }),

        delete: Effect.fn(function* ({ output }) {
          // Not found covers the entry and its profile, which takes its
          // entries with it when deleted.
          yield* cloudextensions
            .deleteProfileEntry({
              profileIdentifier: output.profileId,
              identifier: output.profileEntryId,
            })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
        }),

        // Entries are keyed under their profile, so enumeration walks every
        // profile and lists its entries.
        list: () =>
          cloudextensions.listProfiles.items({}).pipe(
            Stream.flatMap((profile) =>
              cloudextensions.listProfileEntries.items({ profileIdentifier: profile.id }).pipe(
                // The profile may be deleted between the two calls.
                Stream.catchTag("ResourceNotFoundException", () => Stream.empty),
              ),
            ),
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).map((entry) => ({
                profileEntryId: entry.id,
                profileEntryName: entry.name,
                profileEntryArn: entry.arn,
                profileId: entry.profileId,
                extensionId: entry.extensionId,
                resolvedVersion: entry.resolvedVersion,
                approvedCapabilities: [],
                effectiveSettings: {},
              })),
            ),
          ),
      };
    }),
  );
