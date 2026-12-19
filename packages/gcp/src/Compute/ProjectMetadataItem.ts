import * as compute from "@distilled.cloud/gcp/compute_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { GcpEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { waitGlobalOperation } from "./operations.ts";

export type ProjectMetadataItemProps = {
  /** Project whose common instance metadata holds the key. Defaults to the current GCP project. */
  project?: string;
  /**
   * Metadata key: letters, digits, `-`, or `_`, under 128 bytes (e.g.
   * `enable-oslogin`). Changing it replaces the item.
   */
  key: string;
  /** Metadata value (at most 256 KiB). */
  value: string;
};

export type ProjectMetadataItem = Resource<
  "GCP.Compute.ProjectMetadataItem",
  ProjectMetadataItemProps,
  {
    /** Project whose metadata holds the key. */
    project: string;
    /** Metadata key. */
    key: string;
    /** Metadata value. */
    value: string;
  },
  never,
  Providers
>;

/**
 * One key of a project's common instance metadata — the GCP analog of a
 * Terraform `google_compute_project_metadata_item`. Only this key is
 * managed: every other key is left as it is. Writes are read-modify-write
 * under the metadata fingerprint and retried when another writer changed
 * the metadata first.
 *
 * A key that already exists when the stack first deploys belongs to
 * someone else: the deploy refuses to take it over unless adoption is
 * allowed (`--adopt`), so destroying the stack never removes a setting it
 * didn't make.
 *
 * ### Setting a Key
 * **Example:** Turn on OS Login for every VM in the project
 * ```typescript
 * yield* GCP.Compute.ProjectMetadataItem("OsLogin", {
 *   key: "enable-oslogin",
 *   value: "TRUE",
 * });
 * ```
 *
 * ### Updating a Value
 * **Example:** Change the value in place
 * ```typescript
 * yield* GCP.Compute.ProjectMetadataItem("OsLogin", {
 *   key: "enable-oslogin",
 *   value: "FALSE",
 * });
 * ```
 *
 * @resource
 * @category Compute
 */
export const ProjectMetadataItem = Resource<ProjectMetadataItem>("GCP.Compute.ProjectMetadataItem");

const getMetadata = Effect.fn(function* (project: string) {
  const current = yield* compute.getProjects({ project });
  return current.commonInstanceMetadata ?? {};
});

/**
 * Rewrite one key under the observed fingerprint (`undefined` removes it),
 * leaving every other key as observed. Another writer that changed the
 * metadata first makes the fingerprint stale; observe again and retry.
 */
const writeItem = Effect.fn(
  function* (project: string, key: string, value: string | undefined) {
    const metadata = yield* getMetadata(project);
    const items = metadata.items ?? [];
    const existing = items.find((item) => item.key === key);
    if (existing?.value === value) return;
    const next = items.filter((item) => item.key !== key);
    if (value !== undefined) next.push({ key, value });
    const operation = yield* compute.setCommonInstanceMetadataProjects({
      project,
      fingerprint: metadata.fingerprint,
      items: next,
    });
    yield* waitGlobalOperation(project, operation);
  },
  Effect.retry({
    while: (error) => error._tag === "CommonInstanceMetadataFingerprintMismatch",
    times: 8,
    schedule: Schedule.exponential("1 second"),
  }),
);

export const ProjectMetadataItemProvider = () =>
  Provider.succeed(ProjectMetadataItem, {
    stables: ["project", "key"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const env = yield* GcpEnvironment.current;
      const previousProject = output?.project ?? olds?.project ?? env.project;
      const previousKey = output?.key ?? olds?.key;
      if (
        (news.project ?? env.project) !== previousProject ||
        (previousKey !== undefined && news.key !== previousKey)
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const env = yield* GcpEnvironment.current;
      const project = output?.project ?? olds?.project ?? env.project;
      const key = output?.key ?? olds?.key;
      if (key === undefined) return undefined;
      const metadata = yield* getMetadata(project);
      const item = metadata.items?.find((entry) => entry.key === key);
      if (item === undefined) return undefined;
      const attrs = { project, key, value: item.value ?? "" };
      // A metadata key carries no ownership marker: one that exists before
      // this stack set it belongs to someone else, and removing it on
      // delete would undo their setting.
      return output !== undefined ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const env = yield* GcpEnvironment.current;
      const project = news.project ?? env.project;
      yield* writeItem(project, news.key, news.value);
      return { project, key: news.key, value: news.value };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* writeItem(output.project, output.key, undefined).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
