import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { toWire } from "./internal/Case.ts";
import { jsonEqual, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every external storage request names this beta. */
const EXTERNAL_STORAGE_BETA = ["efs-2026-10-01"];

/** The bucket in your own cloud account that holds the organization's files. */
export type ExternalStorageProvider =
  | {
      type: "aws";
      /** The AWS account that owns the bucket. */
      accountId: string;
      /** The S3 bucket's name. */
      bucketName: string;
      /** The bucket's region. */
      region: string;
    }
  | {
      type: "gcp";
      /** The number of the project that owns the bucket. */
      projectNumber: string;
      /** The Cloud Storage bucket's name. */
      bucketName: string;
      /** The bucket's location. */
      region: string;
    };

export interface ExternalStorageProps {
  /**
   * The registration's name. If omitted, a unique name is generated from
   * the stack, stage and logical ID. Renaming updates it in place.
   */
  name?: string;
  /**
   * The bucket in your own cloud. A registration cannot be pointed at
   * another bucket: changing it replaces the registration.
   */
  provider: ExternalStorageProvider;
  /**
   * Whether to activate the storage once it is registered. Activating
   * verifies that Anthropic can reach the bucket, so grant access first.
   * @default true
   */
  activate?: boolean;
}

export interface ExternalStorageAttributes {
  /** The registration's id. */
  externalStorageId: string;
  /** The registration's name. */
  name: string;
  /** `pending_configuration`, `available` or `draining`. */
  status: string;
  /** The bucket the registration points at. */
  provider: ExternalStorageProvider;
}

export interface ExternalStorage extends Resource<
  "Anthropic.ExternalStorage",
  ExternalStorageProps,
  ExternalStorageAttributes,
  never,
  Providers
> {}

/**
 * External storage: a bucket in your own cloud account where Anthropic
 * keeps your organization's files, instead of in its own storage.
 *
 * A registration starts as `pending_configuration`. Grant Anthropic access
 * to the bucket, and activating it verifies that access and makes it
 * `available`.
 *
 * External storage is a feature of enterprise plans: an organization
 * without it is answered `NotFound`. Managing it takes the organization's
 * Admin API key (`adminApiKey` in the Anthropic profile, or
 * `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api
 *
 * ### Registering a bucket
 * **Example:** An S3 bucket declared in the same stack
 * ```typescript
 * const bucket = yield* AWS.S3.Bucket("ClaudeFiles", {});
 * yield* Anthropic.ExternalStorage("Files", {
 *   provider: {
 *     type: "aws",
 *     accountId: "123456789012",
 *     bucketName: bucket.bucketName,
 *     region: "us-east-1",
 *   },
 * });
 * ```
 *
 * **Example:** Register now, activate after access is granted
 * ```typescript
 * yield* Anthropic.ExternalStorage("Files", {
 *   provider: { type: "gcp", projectNumber: "1234567890", bucketName: "claude-files", region: "us" },
 *   activate: false,
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const ExternalStorage = Resource<ExternalStorage>("Anthropic.ExternalStorage");

const toAttributes = (
  storage: organizations.BetaExternalStorage,
  provider: ExternalStorageProvider,
): ExternalStorageAttributes => ({
  externalStorageId: storage.id,
  name: storage.display_name ?? "",
  status: storage.status.type,
  provider,
});

const observeStorage = (externalStorageId: string) =>
  organizations
    .getExternalStorage({
      external_storage_id: externalStorageId,
      anthropicBeta: EXTERNAL_STORAGE_BETA,
    })
    .pipe(
      Effect.map((storage): organizations.BetaExternalStorage | undefined => storage),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asAdmin,
    );

const findByName = (name: string) =>
  organizations.listExternalStorage.items({ anthropicBeta: EXTERNAL_STORAGE_BETA }).pipe(
    Stream.filter((storage) => storage.display_name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

export const ExternalStorageProvider = () =>
  Provider.effect(
    ExternalStorage,
    Effect.gen(function* () {
      return {
        stables: ["externalStorageId", "provider"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          // A registration cannot be pointed at another bucket.
          if (!jsonEqual(news.provider, output.provider)) {
            // The old one goes first, so the new one is not found by the same name.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const storage =
            output !== undefined
              ? yield* observeStorage(output.externalStorageId)
              : yield* findByName(name);
          const provider = output?.provider ?? olds?.provider;
          if (storage === undefined || provider === undefined) return undefined;
          const attrs = toAttributes(storage, provider);
          // A registration has no metadata to stamp: one this stack has no
          // record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);

          // Observe — the id in state, else the registration of this name.
          let storage =
            output !== undefined
              ? yield* observeStorage(output.externalStorageId)
              : yield* findByName(name);

          // Ensure
          if (storage === undefined) {
            yield* session.note(`Registering external storage ${name}...`);
            storage = yield* organizations
              .createExternalStorage({
                display_name: name,
                provider_config: toWire(
                  news.provider,
                ) as organizations.CreateExternalStorageRequestProviderConfig,
                anthropicBeta: EXTERNAL_STORAGE_BETA,
              })
              .pipe(asAdmin);
          }

          // Sync — the name, against what the API reports.
          if (storage.display_name !== name) {
            storage = yield* organizations
              .updateExternalStorage({
                external_storage_id: storage.id,
                display_name: name,
                anthropicBeta: EXTERNAL_STORAGE_BETA,
              })
              .pipe(asAdmin);
          }

          // Sync — activate a registration still waiting to be verified.
          if ((news.activate ?? true) && storage.status.type === "pending_configuration") {
            yield* session.note(`Activating external storage ${name}...`);
            storage = yield* organizations
              .activateExternalStorage({
                external_storage_id: storage.id,
                anthropicBeta: EXTERNAL_STORAGE_BETA,
              })
              .pipe(asAdmin);
          }
          return toAttributes(storage, news.provider);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteExternalStorage({
              external_storage_id: output.externalStorageId,
              anthropicBeta: EXTERNAL_STORAGE_BETA,
            })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asAdmin,
            );
        }),
        // A registration carries no marker of who made it, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): ExternalStorageAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
