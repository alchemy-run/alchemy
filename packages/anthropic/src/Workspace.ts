import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { jsonEqual, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Where a workspace's data lives and where its requests may run. */
export interface WorkspaceDataResidency {
  /**
   * Where the workspace's data is stored. Fixed when the workspace is
   * created: changing it replaces the workspace.
   * @default "us"
   */
  workspaceGeo?: "us" | (string & {});
  /**
   * The geo requests run in when they don't name one.
   * @default "global"
   */
  defaultInferenceGeo?: "global" | "us" | (string & {});
  /**
   * The geos requests may run in: a list, or `"unrestricted"`.
   * @default "unrestricted"
   */
  allowedInferenceGeos?: string[] | "unrestricted";
}

export interface WorkspaceProps {
  /**
   * The workspace's name, 1-40 characters, unique among the organization's
   * active workspaces. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates the workspace in place.
   */
  name?: string;
  /**
   * The colour the Console shows the workspace in, as a hex code.
   * @default assigned by the API
   */
  displayColor?: string;
  /** Where the workspace's data lives and where its requests may run. */
  dataResidency?: WorkspaceDataResidency;
  /**
   * Your own tags. Alchemy adds three of its own (`alchemy::stack`,
   * `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface WorkspaceAttributes {
  /** The workspace's id (`wrkspc_…`). */
  workspaceId: string;
  /** The workspace's name. */
  name: string;
  /** The colour the Console shows the workspace in. */
  displayColor: string;
  /** Where the workspace's data is stored. */
  workspaceGeo: string;
  /** The geo requests run in when they don't name one. */
  defaultInferenceGeo: string;
  /** Your tags, without Alchemy's own. */
  tags: Record<string, string>;
  /** When the workspace was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link Workspace.lookup}: find a workspace this stack doesn't manage. */
export type WorkspaceLookup =
  | {
      /** The workspace's id (`wrkspc_…`). */
      workspaceId: string;
    }
  | {
      /** The name of an active workspace. */
      name: string;
    };

export interface Workspace extends Resource<
  "Anthropic.Workspace",
  WorkspaceProps,
  WorkspaceAttributes,
  never,
  Providers,
  WorkspaceLookup
> {}

/**
 * A workspace: a part of your organization with its own API keys, members,
 * rate limits and usage, and its own agents, files and vaults. Use one per
 * environment or per team, so a key that leaks from staging cannot reach
 * production.
 *
 * Managing workspaces takes the organization's Admin API key
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`),
 * not a workspace's own key.
 *
 * :::caution
 * The API cannot delete a workspace. Destroying this resource **archives**
 * it: its API keys stop working at once, and it cannot be restored. Add
 * `RemovalPolicy.retain()` to keep the workspace when the stack is
 * destroyed.
 * :::
 *
 * A workspace's API keys are created in the Console: the API has no call
 * that mints one.
 * @see https://platform.claude.com/docs/en/api/admin-api/workspaces/create-workspace
 *
 * ### Creating a Workspace
 * **Example:** A workspace per stage
 * ```typescript
 * const workspace = yield* Anthropic.Workspace("Staging", {});
 * ```
 *
 * **Example:** A named workspace, kept in the US
 * ```typescript
 * const workspace = yield* Anthropic.Workspace("Production", {
 *   name: "Production",
 *   dataResidency: { defaultInferenceGeo: "us", allowedInferenceGeos: ["us"] },
 *   tags: { team: "platform" },
 * });
 * ```
 *
 * ### Keeping a workspace when the stack is destroyed
 * **Example:** Retain instead of archive
 * ```typescript
 * const workspace = yield* Anthropic.Workspace("Production", { name: "Production" }).pipe(
 *   RemovalPolicy.retain(),
 * );
 * ```
 *
 * ### Looking up an existing workspace
 * `Workspace.lookup` references a workspace Alchemy doesn't manage. It is
 * read during plan and deploy, never created, updated or archived.
 *
 * **Example:** Add a member to a workspace made in the Console
 * ```typescript
 * const workspace = Anthropic.Workspace.lookup({ name: "Production" });
 * yield* Anthropic.WorkspaceMember("Alice", {
 *   workspace: workspace.workspaceId,
 *   user: "user_01WCz1FkmYMm4gnmykNKUu3Q",
 *   role: "workspace_developer",
 * });
 * ```
 *
 * @resource
 * @product Workspace
 */
export const Workspace = Resource<Workspace>("Anthropic.Workspace");

const INTERNAL_TAG = /^alchemy::/;

const userTags = (tags: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags).filter(
      (entry): entry is [string, string] => !INTERNAL_TAG.test(entry[0]) && entry[1] !== undefined,
    ),
  );

const definedTags = (tags: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

const toAttributes = (workspace: organizations.Workspace): WorkspaceAttributes => ({
  workspaceId: workspace.id,
  name: workspace.name,
  displayColor: workspace.display_color,
  workspaceGeo: workspace.data_residency.workspace_geo,
  defaultInferenceGeo: workspace.data_residency.default_inference_geo,
  tags: userTags(workspace.tags),
  createdAt: workspace.created_at,
});

/** An active workspace by id; `undefined` when it is missing or archived. */
const observeWorkspace = (workspaceId: string) =>
  organizations.getWorkspace({ workspace_id: workspaceId }).pipe(
    Effect.map((workspace): organizations.Workspace | undefined =>
      workspace.archived_at === null ? workspace : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

/** The organization's active workspaces, the default one left out. */
const activeWorkspaces = organizations.listWorkspaces.items({ include_default: false });

/** The active workspace with this name: names are unique among active workspaces. */
const findByName = (name: string) =>
  activeWorkspaces.pipe(
    Stream.filter((workspace) => workspace.name === name && workspace.archived_at === null),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

const isOurs = Effect.fn(function* (id: string, workspace: organizations.Workspace) {
  const expected = yield* createInternalTags(id);
  return Object.entries(expected).every(([key, value]) => workspace.tags[key] === value);
});

export const WorkspaceProvider = () =>
  Provider.effect(
    Workspace,
    Effect.gen(function* () {
      return {
        stables: ["workspaceId", "workspaceGeo", "createdAt"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          const geo = news.dataResidency?.workspaceGeo;
          // Where the data is stored is fixed at creation.
          if (geo !== undefined && geo !== output.workspaceGeo) {
            // The old one goes first, so the new one is not found by the same name.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        lookup: Effect.fn(function* (props) {
          const workspace =
            "workspaceId" in props
              ? yield* observeWorkspace(props.workspaceId)
              : yield* findByName(props.name);
          return workspace === undefined ? undefined : toAttributes(workspace);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name, 40);
          const workspace =
            output !== undefined
              ? yield* observeWorkspace(output.workspaceId)
              : yield* findByName(name);
          if (workspace === undefined) return undefined;
          const attrs = toAttributes(workspace);
          return output !== undefined || (yield* isOurs(id, workspace)) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name, 40);
          const tags = { ...news.tags, ...(yield* createInternalTags(id)) };
          const residency = news.dataResidency;

          // Observe — the id in state, else the active workspace of this name.
          let workspace =
            output !== undefined
              ? yield* observeWorkspace(output.workspaceId)
              : yield* findByName(name);

          // Ensure
          if (workspace === undefined) {
            yield* session.note(`Creating workspace ${name}...`);
            workspace = yield* organizations
              .createWorkspace({
                name,
                display_color: news.displayColor,
                tags,
                data_residency:
                  residency === undefined
                    ? undefined
                    : {
                        workspace_geo: residency.workspaceGeo,
                        default_inference_geo: residency.defaultInferenceGeo,
                        allowed_inference_geos: residency.allowedInferenceGeos,
                      },
              })
              .pipe(asAdmin);
          }

          // Sync — name, colour, residency and tags, against what the API reports.
          // The observed tags are the baseline. A read just after a write can
          // still show the old ones, so a tag this stack last set counts as
          // there too: dropping it must remove it even when the read lags.
          const { removed, upsert } = diffTags(
            { ...output?.tags, ...definedTags(workspace.tags) },
            tags,
          );
          const tagPatch: Record<string, string | null> = {
            ...Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
            ...Object.fromEntries(removed.map((key) => [key, null])),
          };
          const residencyChanged =
            residency !== undefined &&
            ((residency.defaultInferenceGeo !== undefined &&
              residency.defaultInferenceGeo !== workspace.data_residency.default_inference_geo) ||
              (residency.allowedInferenceGeos !== undefined &&
                !jsonEqual(
                  residency.allowedInferenceGeos,
                  workspace.data_residency.allowed_inference_geos,
                )));
          if (
            workspace.name !== name ||
            (news.displayColor !== undefined && news.displayColor !== workspace.display_color) ||
            residencyChanged ||
            Object.keys(tagPatch).length > 0
          ) {
            workspace = yield* organizations
              .updateWorkspace({
                workspace_id: workspace.id,
                name,
                display_color: news.displayColor,
                tags: Object.keys(tagPatch).length > 0 ? tagPatch : undefined,
                data_residency: residencyChanged
                  ? {
                      default_inference_geo: residency?.defaultInferenceGeo,
                      allowed_inference_geos: residency?.allowedInferenceGeos,
                    }
                  : undefined,
              })
              .pipe(asAdmin);
          }
          return toAttributes(workspace);
        }),
        // The API has no delete: archiving is as far as a workspace goes.
        delete: Effect.fn(function* ({ output }) {
          const workspace = yield* observeWorkspace(output.workspaceId);
          if (workspace === undefined) return;
          yield* organizations.archiveWorkspace({ workspace_id: output.workspaceId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
            asAdmin,
          );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(activeWorkspaces).pipe(asAdmin);
          return Array.from(all)
            .filter(
              (workspace) => workspace.archived_at === null && "alchemy::stack" in workspace.tags,
            )
            .map(toAttributes);
        }),
      };
    }),
  );
