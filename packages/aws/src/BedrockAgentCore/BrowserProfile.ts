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
  readAgentCoreTags,
  retryWhileConflict,
  syncAgentCoreTags,
  redact,
} from "./internal.ts";

export interface BrowserProfileProps {
  /**
   * Name of the browser profile. If omitted, a deterministic physical name
   * is generated. Changing it replaces the profile.
   */
  name?: string;
  /**
   * A description of the browser profile. The API has no update for a
   * profile, so changing it replaces the profile.
   */
  description?: string;
  /**
   * Tags to apply to the browser profile.
   */
  tags?: Record<string, string>;
}

export interface BrowserProfile extends Resource<
  "AWS.BedrockAgentCore.BrowserProfile",
  BrowserProfileProps,
  {
    /**
     * The unique identifier of the browser profile.
     */
    profileId: string;
    /**
     * The ARN of the browser profile.
     */
    profileArn: string;
    /**
     * Name of the browser profile.
     */
    name: string;
    /**
     * Current status of the browser profile (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  BrowserProfileLookup
> {}

/**
 * Props for {@link BrowserProfile.lookup}: find a browser profile this
 * stack doesn't manage, in the ambient account and region.
 */
export interface BrowserProfileLookup {
  /** The id of the existing browser profile. */
  profileId: string;
}

/**
 * A browser profile of Amazon Bedrock AgentCore: where a browser session's
 * cookies and local storage are kept, so a later session starts signed in.
 *
 * A session saves into a profile with
 * `AWS.BedrockAgentCore.SaveBrowserSessionProfile`, and a session started
 * with the profile begins from what was saved.
 *
 * ### Declaring a profile
 * **Example:** A profile an agent's browser keeps its sign-in in
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const profile = yield* AWS.BedrockAgentCore.BrowserProfile("Support", {
 *   description: "Signed in to the support console.",
 * });
 * ```
 *
 * @resource
 */
export const BrowserProfile = Resource<BrowserProfile>("AWS.BedrockAgentCore.BrowserProfile");

export const BrowserProfileProvider = () =>
  Provider.effect(
    BrowserProfile,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<BrowserProfileProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const live = (profile: control.GetBrowserProfileResponse | undefined) =>
        profile === undefined || profile.status === "DELETING" || profile.status === "DELETED"
          ? undefined
          : profile;

      const getOrUndefined = Effect.fn(function* (profileId: string) {
        return live(
          yield* control
            .getBrowserProfile({ profileId })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined)),
        );
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listBrowserProfiles.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.profileSummaries ?? [])
          .find(
            (each) => each.name === name && each.status !== "DELETING" && each.status !== "DELETED",
          );
        return summary === undefined ? undefined : yield* getOrUndefined(summary.profileId);
      });

      const toAttributes = (profile: control.GetBrowserProfileResponse) => ({
        profileId: profile.profileId,
        profileArn: profile.profileArn,
        name: profile.name,
        status: profile.status as string,
      });

      return {
        stables: ["profileId", "profileArn", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            (news.description ?? undefined) !== (olds.description ?? undefined)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ profileId }) {
          const profile = yield* getOrUndefined(profileId);
          return profile === undefined ? undefined : toAttributes(profile);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const profile = output?.profileId
            ? yield* getOrUndefined(output.profileId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (profile === undefined) return undefined;
          const attrs = toAttributes(profile);
          const tags = yield* readAgentCoreTags(profile.profileArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let profile = output?.profileId ? yield* getOrUndefined(output.profileId) : undefined;
          if (profile === undefined) profile = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (profile === undefined) {
            const created = yield* control
              .createBrowserProfile({
                name,
                description: redact(props.description),
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            profile =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.profileId);
          }
          if (profile === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `browser profile '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — only its tags can change in place.
          yield* syncAgentCoreTags(profile.profileArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(profile.profileId);
          return toAttributes(profile);
        }),

        delete: Effect.fn(function* ({ output }) {
          // A profile a session is saving into is refused for a moment.
          yield* control.deleteBrowserProfile({ profileId: output.profileId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.profileId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (profile) => profile === undefined,
              times: 20,
            }),
          );
        }),
      };
    }),
  );
