import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  holds,
  readAgentCoreTags,
  redact,
  retryWhileConflict,
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface ConfigurationBundleProps {
  /**
   * Name of the bundle. If omitted, a deterministic physical name is
   * generated. Changing it replaces the bundle.
   */
  bundleName?: string;
  /**
   * A description of the bundle.
   */
  description?: string;
  /**
   * The configuration of each component, by the component's id, passed
   * through to the AgentCore API unchanged. Changing it commits a new
   * version of the bundle.
   */
  components: Record<string, control.ComponentConfiguration>;
  /**
   * The message of the version a change commits.
   * @default "Deployed by Alchemy"
   */
  commitMessage?: string;
  /**
   * The ARN of the KMS key the bundle is encrypted with. Changing it
   * replaces the bundle.
   * @default a key the service owns
   */
  kmsKeyArn?: string;
  /**
   * Tags to apply to the bundle.
   */
  tags?: Record<string, string>;
}

export interface ConfigurationBundle extends Resource<
  "AWS.BedrockAgentCore.ConfigurationBundle",
  ConfigurationBundleProps,
  {
    /**
     * The unique identifier of the bundle.
     */
    bundleId: string;
    /**
     * The ARN of the bundle, which a gateway rule's action names.
     */
    bundleArn: string;
    /**
     * Name of the bundle.
     */
    bundleName: string;
    /**
     * The bundle's latest version, which a gateway rule's action names.
     */
    versionId: string;
  },
  never,
  undefined,
  ConfigurationBundleLookup
> {}

/**
 * Props for {@link ConfigurationBundle.lookup}: find a bundle this stack
 * doesn't manage, in the ambient account and region.
 */
export interface ConfigurationBundleLookup {
  /** The id of the existing bundle. */
  bundleId: string;
}

/**
 * A configuration bundle of Amazon Bedrock AgentCore: versioned settings
 * for an agent's components, which a gateway rule applies to the requests
 * it matches.
 *
 * Each change commits a new version. A gateway rule names a bundle and a
 * version, or splits requests between versions by weight, so a setting is
 * tried on a share of traffic before all of it.
 *
 * ### Declaring a bundle
 * **Example:** Settings for one component
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const settings = yield* AWS.BedrockAgentCore.ConfigurationBundle("Settings", {
 *   components: {
 *     [runtime.agentRuntimeArn]: { configuration: { temperature: 0.2 } },
 *   },
 * });
 * ```
 *
 * @resource
 */
export const ConfigurationBundle = Resource<ConfigurationBundle>(
  "AWS.BedrockAgentCore.ConfigurationBundle",
);

export const ConfigurationBundleProvider = () =>
  Provider.effect(
    ConfigurationBundle,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<ConfigurationBundleProps, "bundleName">,
      ) {
        return props.bundleName ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (bundleId: string) {
        return yield* control
          .getConfigurationBundle({ bundleId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listConfigurationBundles.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.bundles ?? [])
          .find((each) => each.bundleName === name);
        return summary === undefined ? undefined : yield* getOrUndefined(summary.bundleId);
      });

      const toAttributes = (bundle: control.GetConfigurationBundleResponse) => ({
        bundleId: bundle.bundleId,
        bundleArn: bundle.bundleArn,
        bundleName: bundle.bundleName,
        versionId: bundle.versionId,
      });

      return {
        stables: ["bundleId", "bundleArn", "bundleName"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.bundleName ?? (yield* createName(id, olds));
          if (
            (news.bundleName !== undefined && news.bundleName !== name) ||
            (news.kmsKeyArn ?? undefined) !== (olds.kmsKeyArn ?? undefined)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ bundleId }) {
          const bundle = yield* getOrUndefined(bundleId);
          return bundle === undefined ? undefined : toAttributes(bundle);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const bundle = output?.bundleId
            ? yield* getOrUndefined(output.bundleId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (bundle === undefined) return undefined;
          const attrs = toAttributes(bundle);
          const tags = yield* readAgentCoreTags(bundle.bundleArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.bundleName ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const commitMessage = props.commitMessage ?? "Deployed by Alchemy";

          // 1. OBSERVE
          let bundle = output?.bundleId ? yield* getOrUndefined(output.bundleId) : undefined;
          if (bundle === undefined) bundle = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (bundle === undefined) {
            const created = yield* control
              .createConfigurationBundle({
                bundleName: name,
                description: redact(props.description),
                components: props.components,
                commitMessage,
                kmsKeyArn: props.kmsKeyArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            bundle =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.bundleId).pipe(
                    // A bundle is readable a moment after it is created.
                    Effect.repeat({
                      schedule: Schedule.fixed("2 seconds"),
                      until: (found) => found !== undefined,
                      times: 10,
                    }),
                  );
          }
          if (bundle === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `configuration bundle '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — a change is a new version on top of the OBSERVED one.
          const drifted =
            (unredact(bundle.description) ?? undefined) !== props.description ||
            Object.keys(bundle.components).length !== Object.keys(props.components).length ||
            !holds(bundle.components, props.components);
          if (drifted) {
            yield* control
              .updateConfigurationBundle({
                bundleId: bundle.bundleId,
                description: redact(props.description),
                components: props.components,
                parentVersionIds: [bundle.versionId],
                commitMessage,
              })
              .pipe(retryWhileConflict);
            bundle = (yield* getOrUndefined(bundle.bundleId)) ?? bundle;
          }
          yield* syncAgentCoreTags(bundle.bundleArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(bundle.bundleId);
          return toAttributes(bundle);
        }),

        delete: Effect.fn(function* ({ output }) {
          // A bundle a gateway rule still applies is refused for a moment.
          yield* control.deleteConfigurationBundle({ bundleId: output.bundleId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.bundleId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (bundle) => bundle === undefined,
              times: 20,
            }),
          );
        }),
      };
    }),
  );
