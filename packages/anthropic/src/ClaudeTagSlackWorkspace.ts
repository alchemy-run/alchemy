import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** Every Claude Tag request names this beta. */
const CLAUDE_TAG_BETA = ["experimental-claude-tag-2026-10-21"];

/** The Slack workspace the props name is not connected to Claude Tag. */
export class ClaudeTagSlackWorkspaceNotFound extends Data.TaggedError(
  "Anthropic.ClaudeTagSlackWorkspaceNotFound",
)<{
  readonly message: string;
}> {}

/** What Claude Tag does in a place: a setting left out is inherited. */
export interface ClaudeTagSettings {
  /** Whether Claude answers. */
  enabled?: boolean;
  /** What Claude is told about the place. */
  instructions?: string;
  /** The Claude model that answers. */
  model?: string;
  /** The id of the {@link Environment} Claude's sessions run in. */
  environment?: string;
  /** When Claude replies. */
  replyMode?: "mention_only" | "thread" | "always_awake" | "automatic";
}

export interface ClaudeTagSlackWorkspaceProps extends ClaudeTagSettings {
  /**
   * The id (`T…`) of a Slack workspace already connected to Claude Tag in
   * the Console. Changing it replaces this resource.
   */
  slackWorkspace: string;
}

export interface ClaudeTagSlackWorkspaceAttributes {
  /** The id of the workspace's settings. */
  workspaceSettingsId: string;
  /** The Slack workspace's id. */
  slackWorkspace: string;
  /** The settings before this stack first changed them; destroying puts them back. */
  before: ClaudeTagSettings;
}

export interface ClaudeTagSlackWorkspace extends Resource<
  "Anthropic.ClaudeTagSlackWorkspace",
  ClaudeTagSlackWorkspaceProps,
  ClaudeTagSlackWorkspaceAttributes,
  never,
  Providers
> {}

/**
 * How Claude Tag, Claude in Slack, behaves across one Slack workspace: the
 * settings every channel inherits unless it has its own
 * ({@link ClaudeTagSlackChannel}).
 *
 * A Slack workspace is connected in the Console, so this resource
 * configures one that is and never connects or disconnects it. Destroying
 * the resource puts back the settings it had before the stack first
 * changed them.
 *
 * Claude Tag is an experimental beta. Managing it takes an Admin API key
 * with the `write:claude_tag` scope (`adminApiKey` in the Anthropic
 * profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/claude-tag/overview
 *
 * ### Configuring a workspace
 * **Example:** Answer only when mentioned, everywhere
 * ```typescript
 * yield* Anthropic.ClaudeTagSlackWorkspace("Acme", {
 *   slackWorkspace: "T024BE7LD",
 *   replyMode: "mention_only",
 *   instructions: "You are the assistant of Acme's engineering team.",
 * });
 * ```
 *
 * @resource
 * @product Claude Tag
 */
export const ClaudeTagSlackWorkspace = Resource<ClaudeTagSlackWorkspace>(
  "Anthropic.ClaudeTagSlackWorkspace",
);

type Workspace = organizations.BetaClaudeTagSlackWorkspace;

const toWire = (settings: ClaudeTagSettings) => ({
  enabled: settings.enabled ?? null,
  instructions: settings.instructions ?? null,
  model: settings.model ?? null,
  environment_id: settings.environment ?? null,
  reply_mode: settings.replyMode === undefined ? null : { type: settings.replyMode },
});

const fromWire = (settings: Workspace["settings"]): ClaudeTagSettings => ({
  ...(settings.enabled === null ? {} : { enabled: settings.enabled }),
  ...(settings.instructions === null ? {} : { instructions: settings.instructions }),
  ...(settings.model === null ? {} : { model: settings.model }),
  ...(settings.environment_id === null ? {} : { environment: settings.environment_id }),
  ...(settings.reply_mode === null
    ? {}
    : { replyMode: settings.reply_mode.type as ClaudeTagSettings["replyMode"] }),
});

const same = (a: ClaudeTagSettings, b: ClaudeTagSettings) =>
  a.enabled === b.enabled &&
  a.instructions === b.instructions &&
  a.model === b.model &&
  a.environment === b.environment &&
  a.replyMode === b.replyMode;

/** The connected workspace's own settings, without what it inherits. */
const findWorkspace = (slackWorkspace: string) =>
  organizations.listSlackWorkspaces
    .items({ slack_workspace_id: slackWorkspace, anthropicBeta: CLAUDE_TAG_BETA })
    .pipe(
      Stream.filter((workspace) => workspace.slack.workspace_id === slackWorkspace),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      asAdmin,
    );

const set = (id: string, settings: ClaudeTagSettings) =>
  organizations
    .updateSlackWorkspace({ id, settings: toWire(settings), anthropicBeta: CLAUDE_TAG_BETA })
    .pipe(asAdmin);

export const ClaudeTagSlackWorkspaceProvider = () =>
  Provider.effect(
    ClaudeTagSlackWorkspace,
    Effect.gen(function* () {
      return {
        stables: ["workspaceSettingsId", "slackWorkspace", "before"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.slackWorkspace !== output.slackWorkspace) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const workspace = yield* findWorkspace(output.slackWorkspace);
          return workspace === undefined
            ? undefined
            : {
                workspaceSettingsId: workspace.id,
                slackWorkspace: output.slackWorkspace,
                before: output.before,
              };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the workspace must already be connected.
          const workspace = yield* findWorkspace(news.slackWorkspace);
          if (workspace === undefined) {
            return yield* new ClaudeTagSlackWorkspaceNotFound({
              message: `The Slack workspace ${news.slackWorkspace} is not connected to Claude Tag. Connect it in the Console first.`,
            });
          }
          const observed = fromWire(workspace.settings);
          const before = output?.before ?? observed;

          // Sync
          const { slackWorkspace: _, ...desired } = news;
          if (!same(observed, desired)) {
            yield* session.note(`Configuring Claude Tag in ${news.slackWorkspace}...`);
            yield* set(workspace.id, desired);
          }
          return {
            workspaceSettingsId: workspace.id,
            slackWorkspace: news.slackWorkspace,
            before,
          };
        }),
        // Puts back the settings the workspace had; it stays connected.
        delete: Effect.fn(function* ({ output }) {
          const workspace = yield* findWorkspace(output.slackWorkspace);
          if (workspace === undefined) return;
          if (!same(fromWire(workspace.settings), output.before)) {
            yield* set(workspace.id, output.before);
          }
        }),
      };
    }),
  );
