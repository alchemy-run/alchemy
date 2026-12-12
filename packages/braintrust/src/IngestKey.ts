import * as IngestKeys from "@distilled.cloud/braintrust/ingest_keys";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type IngestKeyProps = IngestKeys.CreateIngestKeyRequest;

export interface IngestKeyAttrs extends Omit<IngestKeys.CreateIngestKeyResponse, "url"> {
  /** The secret ingest URL (exposed once on create, kept Redacted in state). */
  readonly url: Redacted.Redacted<string>;
}

export type IngestKey = Resource<
  "Braintrust.IngestKey",
  IngestKeyProps,
  IngestKeyAttrs,
  never,
  Providers
>;

/**
 * A Braintrust ingest key — a project-scoped write-only credential for
 * streaming telemetry and log events into a project.
 *
 * Ingest keys are immutable; changing `project_id` or `name` replaces the key.
 *
 * Braintrust returns the key only once. If creation succeeds but the stack
 * cannot save state, revoke the orphaned credential before redeploying.
 *
 * @see https://www.braintrust.dev/docs/api-reference/ingest-keys/create-ingest-key
 *
 * ### Creating an IngestKey
 * ```typescript
 * const key = yield* Braintrust.IngestKey("LogsIngestKey", {
 *   project_id: project.id,
 *   name: "prod-otel-ingest",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const IngestKey = Resource<IngestKey>("Braintrust.IngestKey");

export const IngestKeyProvider = () =>
  Provider.effect(
    IngestKey,
    Effect.gen(function* () {
      const create = yield* IngestKeys.createIngestKey;
      const del = yield* IngestKeys.deleteIngestKey;

      const findById = (project_id: string, id: string) =>
        Stream.runCollect(IngestKeys.listIngestKeys.items({ project_id })).pipe(
          Effect.map((chunk) => Array.from(chunk).find((k) => k.id === id)),
          catchNotFound,
        );

      return {
        stables: ["id", "org_id", "project_id", "created", "url"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id || olds.name !== news.name) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id || !output?.project_id) return undefined;
          return yield* findById(output.project_id, output.id).pipe(
            Effect.map((current) =>
              current
                ? {
                    ...current,
                    url: output.url,
                  }
                : undefined,
            ),
          );
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id ? yield* findById(news.project_id, output.id) : undefined;

          if (observed !== undefined) {
            return {
              ...observed,
              url: output!.url,
            };
          }

          const created = yield* create(news);
          return {
            ...created,
            url: Redacted.isRedacted(created.url) ? created.url : Redacted.make(created.url),
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
