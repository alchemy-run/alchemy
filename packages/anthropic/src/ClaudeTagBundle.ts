import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** Every Claude Tag request names this beta. */
const CLAUDE_TAG_BETA = ["experimental-claude-tag-2026-10-21"];

/** The bundle the props name does not exist. */
export class ClaudeTagBundleNotFound extends Data.TaggedError("Anthropic.ClaudeTagBundleNotFound")<{
  readonly message: string;
}> {}

export interface ClaudeTagBundleProps {
  /**
   * The id of a bundle your organization already has. Bundles are made in
   * the Console; the API cannot create one. Changing it replaces this
   * resource.
   */
  bundle: string;
  /**
   * What Claude is told wherever the bundle applies.
   * @default none
   */
  instructions?: string;
  /**
   * The ids of the {@link Plugin}s the bundle gives Claude. The list
   * replaces the bundle's whole.
   * @default left as they are
   */
  plugins?: string[];
  /**
   * The repositories (`owner/name`) Claude may read and write through the
   * bundle. The list replaces the bundle's whole.
   * @default left as they are
   */
  repositories?: string[];
  /**
   * The repositories (`owner/name`) Claude may only read.
   * @default left as they are
   */
  readOnlyRepositories?: string[];
  /**
   * The Slack channels (`C…`) the bundle applies in. Targets not listed
   * here or in `slackWorkspaces` are removed.
   * @default none
   */
  slackChannels?: string[];
  /**
   * The Slack workspaces (`T…`) the bundle applies in, in every channel.
   * @default none
   */
  slackWorkspaces?: string[];
}

export interface ClaudeTagBundleAttributes {
  /** The bundle's id. */
  bundleId: string;
  /** The bundle's name. */
  name: string;
  /** The Slack channels the bundle applies in. */
  slackChannels: string[];
  /** The Slack workspaces the bundle applies in. */
  slackWorkspaces: string[];
  /**
   * The instructions and targets the bundle had before this stack first
   * changed them; destroying puts them back.
   */
  before: {
    instructions: string | undefined;
    slackChannels: string[];
    slackWorkspaces: string[];
  };
}

export interface ClaudeTagBundle extends Resource<
  "Anthropic.ClaudeTagBundle",
  ClaudeTagBundleProps,
  ClaudeTagBundleAttributes,
  never,
  Providers
> {}

/**
 * A Claude Tag bundle's instructions, and where it applies: the Slack
 * channels and workspaces in which Claude gets the bundle's tools and
 * knowledge.
 *
 * A bundle is made in the Console, so this resource configures one that
 * exists and never creates or removes it. Destroying the resource puts
 * back the instructions and targets the bundle had before the stack first
 * changed them; the bundle, its plugins and its repositories stay.
 *
 * Claude Tag is an experimental beta. Managing it takes an Admin API key
 * with the `write:claude_tag` scope (`adminApiKey` in the Anthropic
 * profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/claude-tag/overview
 *
 * ### Applying a bundle
 * **Example:** The on-call runbooks, in two channels
 * ```typescript
 * yield* Anthropic.ClaudeTagBundle("Runbooks", {
 *   bundle: "bndl_01WCz1FkmYMm4gnmykNKUu3Q",
 *   instructions: "Quote the runbook step you are following.",
 *   slackChannels: ["C061EG9SL", "C0G9QF9GW"],
 * });
 * ```
 *
 * ### Giving a bundle plugins and repositories
 * **Example:** A plugin published in the same stack, and one repository
 * ```typescript
 * const reviewer = yield* Anthropic.Plugin("Reviewer", { dir: "./plugins/reviewer" });
 * yield* Anthropic.ClaudeTagBundle("Engineering", {
 *   bundle: "bndl_01WCz1FkmYMm4gnmykNKUu3Q",
 *   plugins: [reviewer.pluginId],
 *   repositories: ["acme/agents"],
 *   readOnlyRepositories: ["acme/docs"],
 * });
 * ```
 *
 * @resource
 * @product Claude Tag
 */
export const ClaudeTagBundle = Resource<ClaudeTagBundle>("Anthropic.ClaudeTagBundle");

const observeBundle = (bundleId: string) =>
  organizations.getBundle({ bundle_id: bundleId, anthropicBeta: CLAUDE_TAG_BETA }).pipe(
    Effect.map((found): organizations.BetaClaudeTagBundle | undefined => found),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

/** A bundle's targets, each with the Slack id it points at. */
const observeTargets = (bundleId: string) =>
  organizations.listBundleTargets
    .items({ bundle_id: bundleId, anthropicBeta: CLAUDE_TAG_BETA })
    .pipe(
      Stream.runCollect,
      Effect.map((targets) =>
        Array.from(targets).map((target) =>
          "slack_channel_id" in target
            ? { id: target.id, kind: "channel" as const, slackId: target.slack_channel_id }
            : { id: target.id, kind: "workspace" as const, slackId: target.slack_workspace_id },
        ),
      ),
      asAdmin,
    );

/** Makes the bundle's targets exactly these channels and workspaces. */
const syncTargets = Effect.fn(function* (
  bundleId: string,
  channels: ReadonlyArray<string>,
  workspaces: ReadonlyArray<string>,
) {
  const observed = yield* observeTargets(bundleId);
  const wanted = [
    ...channels.map((slackId) => ({ kind: "channel" as const, slackId })),
    ...workspaces.map((slackId) => ({ kind: "workspace" as const, slackId })),
  ];
  const has = (kind: string, slackId: string) =>
    observed.some((target) => target.kind === kind && target.slackId === slackId);
  yield* Effect.forEach(
    wanted.filter((target) => !has(target.kind, target.slackId)),
    (target) =>
      organizations
        .createBundleTarget({
          bundle_id: bundleId,
          body:
            target.kind === "channel"
              ? { type: "slack_channel", slack_channel_id: target.slackId }
              : { type: "slack_workspace", slack_workspace_id: target.slackId },
          anthropicBeta: CLAUDE_TAG_BETA,
        })
        .pipe(asAdmin),
  );
  yield* Effect.forEach(
    observed.filter(
      (target) =>
        !wanted.some((want) => want.kind === target.kind && want.slackId === target.slackId),
    ),
    (target) =>
      organizations
        .deleteBundleTarget({
          bundle_id: bundleId,
          target_id: target.id,
          anthropicBeta: CLAUDE_TAG_BETA,
        })
        .pipe(
          Effect.catchTag("NotFound", () => Effect.void),
          asAdmin,
        ),
  );
});

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

const setInstructions = (bundleId: string, instructions: string | undefined) =>
  organizations
    .updateBundle({
      bundle_id: bundleId,
      instructions: instructions ?? null,
      anthropicBeta: CLAUDE_TAG_BETA,
    })
    .pipe(asAdmin);

export const ClaudeTagBundleProvider = () =>
  Provider.effect(
    ClaudeTagBundle,
    Effect.gen(function* () {
      return {
        stables: ["bundleId", "before"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.bundle !== output.bundleId) return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const bundle = yield* observeBundle(output.bundleId);
          if (bundle === undefined) return undefined;
          const targets = yield* observeTargets(bundle.id);
          return {
            bundleId: bundle.id,
            name: bundle.display_name,
            slackChannels: targets.flatMap((t) => (t.kind === "channel" ? [t.slackId] : [])).sort(),
            slackWorkspaces: targets
              .flatMap((t) => (t.kind === "workspace" ? [t.slackId] : []))
              .sort(),
            before: output.before,
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the bundle must already exist.
          const bundle = yield* observeBundle(news.bundle);
          if (bundle === undefined) {
            return yield* new ClaudeTagBundleNotFound({
              message: `There is no Claude Tag bundle ${news.bundle}. Make one in the Console and use its id.`,
            });
          }

          // What the bundle had before this stack first changed it.
          const found = yield* observeTargets(bundle.id);
          const before = output?.before ?? {
            instructions: bundle.instructions ?? undefined,
            slackChannels: found.flatMap((t) => (t.kind === "channel" ? [t.slackId] : [])).sort(),
            slackWorkspaces: found
              .flatMap((t) => (t.kind === "workspace" ? [t.slackId] : []))
              .sort(),
          };

          // Sync — instructions, then targets, against what the API reports.
          if ((bundle.instructions ?? undefined) !== news.instructions) {
            yield* session.note(`Setting the instructions of bundle ${bundle.display_name}...`);
            yield* setInstructions(bundle.id, news.instructions);
          }
          // Sync — plugins and repositories, only where the props name them.
          if (news.plugins !== undefined) {
            const observed = yield* organizations
              .getBundlePlugins({ bundle_id: bundle.id, anthropicBeta: CLAUDE_TAG_BETA })
              .pipe(asAdmin);
            if (!sameSet(observed.plugin_ids, news.plugins)) {
              yield* organizations
                .updateBundlePlugins({
                  bundle_id: bundle.id,
                  plugin_ids: [...news.plugins],
                  anthropicBeta: CLAUDE_TAG_BETA,
                })
                .pipe(asAdmin);
            }
          }
          if (news.repositories !== undefined || news.readOnlyRepositories !== undefined) {
            const observed = yield* organizations
              .getBundleRepositories({ bundle_id: bundle.id, anthropicBeta: CLAUDE_TAG_BETA })
              .pipe(asAdmin);
            const writable = news.repositories ?? observed.repositories;
            const readOnly = news.readOnlyRepositories ?? observed.read_only_repositories;
            if (
              !sameSet(observed.repositories, writable) ||
              !sameSet(observed.read_only_repositories, readOnly)
            ) {
              yield* organizations
                .updateBundleRepositories({
                  bundle_id: bundle.id,
                  repositories: [...writable],
                  read_only_repositories: [...readOnly],
                  anthropicBeta: CLAUDE_TAG_BETA,
                })
                .pipe(asAdmin);
            }
          }
          const channels = news.slackChannels ?? [];
          const workspaces = news.slackWorkspaces ?? [];
          yield* syncTargets(bundle.id, channels, workspaces);
          return {
            bundleId: bundle.id,
            name: bundle.display_name,
            slackChannels: [...channels].sort(),
            slackWorkspaces: [...workspaces].sort(),
            before,
          };
        }),
        // Puts back the targets and instructions it found; the bundle stays.
        delete: Effect.fn(function* ({ output }) {
          const bundle = yield* observeBundle(output.bundleId);
          if (bundle === undefined) return;
          const before = output.before;
          yield* syncTargets(bundle.id, before.slackChannels, before.slackWorkspaces);
          if ((bundle.instructions ?? undefined) !== before.instructions) {
            yield* setInstructions(bundle.id, before.instructions);
          }
        }),
      };
    }),
  );
