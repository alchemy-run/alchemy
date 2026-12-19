import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** Every Claude Tag request names this beta. */
const CLAUDE_TAG_BETA = ["experimental-claude-tag-2026-10-21"];

export interface ClaudeTagSlackChannelProps {
  /** The Slack workspace's id (`T…`). Changing it replaces the channel's settings. */
  slackWorkspace: string;
  /** The Slack channel's id (`C…`). Changing it replaces the channel's settings. */
  slackChannel: string;
  /**
   * Whether Claude answers in the channel.
   * @default the workspace's setting
   */
  enabled?: boolean;
  /** What Claude is told about this channel: who is in it, and how to answer. */
  instructions?: string;
  /**
   * The Claude model that answers here.
   * @default the workspace's setting
   */
  model?: string;
  /**
   * The id of the {@link Environment} Claude's sessions for this channel
   * run in.
   * @default the workspace's setting
   */
  environment?: string;
  /**
   * When Claude replies: only when mentioned, in threads it is part of,
   * to every message, or as it judges.
   * @default the workspace's setting
   */
  replyMode?: "mention_only" | "thread" | "always_awake" | "automatic";
}

export interface ClaudeTagSlackChannelAttributes {
  /** The id of the channel's settings. */
  channelSettingsId: string;
  /** The Slack workspace's id. */
  slackWorkspace: string;
  /** The Slack channel's id. */
  slackChannel: string;
}

export interface ClaudeTagSlackChannel extends Resource<
  "Anthropic.ClaudeTagSlackChannel",
  ClaudeTagSlackChannelProps,
  ClaudeTagSlackChannelAttributes,
  never,
  Providers
> {}

/**
 * How Claude Tag, Claude in Slack, behaves in one Slack channel: whether it
 * answers there, with what instructions and model, and in which
 * environment its sessions run.
 *
 * A setting left out is inherited from the Slack workspace. Destroying the
 * resource removes the channel's own settings, and it inherits all of them
 * again. The Slack workspace must already be connected in the Console.
 *
 * Claude Tag is an experimental beta. Managing it takes an Admin API key
 * with the `write:claude_tag` scope (`adminApiKey` in the Anthropic
 * profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/claude-tag/overview
 *
 * ### Configuring a channel
 * **Example:** A support channel with its own instructions
 * ```typescript
 * yield* Anthropic.ClaudeTagSlackChannel("Support", {
 *   slackWorkspace: "T024BE7LD",
 *   slackChannel: "C061EG9SL",
 *   instructions: "Answer customer questions from the public docs. Never promise a date.",
 *   replyMode: "mention_only",
 * });
 * ```
 *
 * **Example:** Sessions in an environment declared in the same stack
 * ```typescript
 * const sandbox = yield* Anthropic.Environment("TagSandbox", {});
 * yield* Anthropic.ClaudeTagSlackChannel("Engineering", {
 *   slackWorkspace: "T024BE7LD",
 *   slackChannel: "C0G9QF9GW",
 *   environment: sandbox.environmentId,
 * });
 * ```
 *
 * @resource
 * @product Claude Tag
 */
export const ClaudeTagSlackChannel = Resource<ClaudeTagSlackChannel>(
  "Anthropic.ClaudeTagSlackChannel",
);

type Channel = organizations.BetaClaudeTagSlackChannel;

const toAttributes = (channel: Channel): ClaudeTagSlackChannelAttributes => ({
  channelSettingsId: channel.id,
  slackWorkspace: channel.slack.workspace_id,
  slackChannel: channel.slack.channel_id,
});

const toSettings = (props: ClaudeTagSlackChannelProps) => ({
  enabled: props.enabled ?? null,
  instructions: props.instructions ?? null,
  model: props.model ?? null,
  environment_id: props.environment ?? null,
  reply_mode: props.replyMode === undefined ? null : { type: props.replyMode },
});

/** The settings this channel has of its own, if any. */
const findChannel = (slackWorkspace: string, slackChannel: string) =>
  organizations.listSlackChannels
    .items({ slack_workspace_id: slackWorkspace, anthropicBeta: CLAUDE_TAG_BETA })
    .pipe(
      Stream.filter((channel) => channel.slack.channel_id === slackChannel),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      asAdmin,
    );

const sameSettings = (channel: Channel, props: ClaudeTagSlackChannelProps) => {
  const desired = toSettings(props);
  return (
    channel.settings.enabled === desired.enabled &&
    channel.settings.instructions === desired.instructions &&
    channel.settings.model === desired.model &&
    channel.settings.environment_id === desired.environment_id &&
    (channel.settings.reply_mode?.type ?? null) === (desired.reply_mode?.type ?? null)
  );
};

export const ClaudeTagSlackChannelProvider = () =>
  Provider.effect(
    ClaudeTagSlackChannel,
    Effect.gen(function* () {
      return {
        stables: ["channelSettingsId", "slackWorkspace", "slackChannel"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (
            news.slackWorkspace !== output.slackWorkspace ||
            news.slackChannel !== output.slackChannel
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const slackWorkspace = output?.slackWorkspace ?? olds?.slackWorkspace;
          const slackChannel = output?.slackChannel ?? olds?.slackChannel;
          if (slackWorkspace === undefined || slackChannel === undefined) return undefined;
          const channel = yield* findChannel(slackWorkspace, slackChannel);
          if (channel === undefined) return undefined;
          // Settings this stack has no record of writing are somebody else's.
          return output !== undefined ? toAttributes(channel) : Unowned(toAttributes(channel));
        }),
        reconcile: Effect.fn(function* ({ news, session }) {
          // Observe — a channel has one set of settings of its own.
          let channel = yield* findChannel(news.slackWorkspace, news.slackChannel);

          // Ensure
          if (channel === undefined) {
            yield* session.note(`Configuring Claude Tag in ${news.slackChannel}...`);
            channel = yield* organizations
              .createSlackChannel({
                slack: { workspace_id: news.slackWorkspace, channel_id: news.slackChannel },
                settings: toSettings(news),
                anthropicBeta: CLAUDE_TAG_BETA,
              })
              .pipe(asAdmin);
          }

          // Sync — every setting, against what the API reports.
          if (!sameSettings(channel, news)) {
            channel = yield* organizations
              .updateSlackChannel({
                id: channel.id,
                settings: toSettings(news),
                anthropicBeta: CLAUDE_TAG_BETA,
              })
              .pipe(asAdmin);
          }
          return toAttributes(channel);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteSlackChannel({ id: output.channelSettingsId, anthropicBeta: CLAUDE_TAG_BETA })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asAdmin,
            );
        }),
        // Settings carry no marker of who set them, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): ClaudeTagSlackChannelAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
