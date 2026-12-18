import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { toWire } from "./internal/Case.ts";
import {
  FeatureUnavailable,
  isGeneratedName,
  jsonEqual,
  physicalName,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** The key in your own cloud that encrypts the organization's data. */
export type ExternalKeyProvider =
  | {
      type: "aws";
      /** The KMS key's ARN. */
      kmsArn: string;
      /** The key's region, when the ARN does not say. */
      region?: string;
      /** A role Anthropic assumes to use the key. */
      roleArn?: string;
    }
  | {
      type: "gcp";
      /** The Cloud KMS key's full resource name. */
      keyName: string;
    }
  | {
      type: "azure";
      /** The Key Vault's URI. */
      vaultUri: string;
      /** The key's name in the vault. */
      keyName: string;
      /** The Entra tenant that owns the vault. */
      tenantId: string;
      /** The client id of the identity Anthropic uses. */
      clientId?: string;
    };

export interface ExternalKeyProps {
  /**
   * The key's name. If omitted, a unique name is generated from the stack,
   * stage and logical ID. Renaming updates it in place.
   */
  name?: string;
  /** The key in your own cloud. */
  provider: ExternalKeyProvider;
  /**
   * The geo whose data the key encrypts. Fixed when the key is registered:
   * changing it replaces the registration.
   * @default the organization's geo
   */
  geo?: string;
}

export interface ExternalKeyAttributes {
  /** The registration's id. Pass it as a workspace's external key. */
  externalKeyId: string;
  /** The registration's name. */
  name: string;
  /** The geo whose data the key encrypts. */
  geo: string;
  /** Which cloud the key is in. */
  providerType: string;
}

export interface ExternalKey extends Resource<
  "Anthropic.ExternalKey",
  ExternalKeyProps,
  ExternalKeyAttributes,
  never,
  Providers
> {}

/**
 * An external key: a key in your own cloud's key management service that
 * Anthropic encrypts your organization's stored data with. Revoke the key
 * in your cloud, and the data can no longer be read.
 *
 * Customer-managed keys are a feature of enterprise plans: an organization
 * without it is answered `NotFound`.
 *
 * Managing external keys takes the organization's Admin API key
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api
 *
 * ### Registering a key
 * **Example:** An AWS KMS key
 * ```typescript
 * const key = yield* Anthropic.ExternalKey("DataKey", {
 *   provider: {
 *     type: "aws",
 *     kmsArn: "arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab",
 *     roleArn: "arn:aws:iam::123456789012:role/AnthropicKeyAccess",
 *   },
 * });
 * ```
 *
 * **Example:** A Google Cloud KMS key
 * ```typescript
 * const key = yield* Anthropic.ExternalKey("DataKey", {
 *   provider: {
 *     type: "gcp",
 *     keyName: "projects/acme/locations/us/keyRings/claude/cryptoKeys/data",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const ExternalKey = Resource<ExternalKey>("Anthropic.ExternalKey");

const toAttributes = (key: organizations.ExternalKey): ExternalKeyAttributes => ({
  externalKeyId: key.id,
  name: key.display_name ?? "",
  geo: key.geo,
  providerType: key.provider_config.type,
});

/**
 * Whether a key that answered `NotFound` is gone: an organization without
 * customer-managed keys answers the same for the whole list.
 */
const confirmGone = organizations.listExternalKeys.items({}).pipe(
  Stream.take(1),
  Stream.runDrain,
  Effect.catchTag("NotFound", () =>
    Effect.fail(
      new FeatureUnavailable({
        message:
          "This organization does not have customer-managed keys, so its keys cannot be read.",
      }),
    ),
  ),
);

const observeKey = (externalKeyId: string) =>
  organizations.getExternalKey({ external_key_id: externalKeyId }).pipe(
    Effect.map((key): organizations.ExternalKey | undefined => key),
    Effect.catchTag("NotFound", () => Effect.as(confirmGone, undefined)),
    asAdmin,
  );

const findByName = (name: string) =>
  organizations.listExternalKeys.items({}).pipe(
    Stream.filter((key) => key.display_name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

export const ExternalKeyProvider = () =>
  Provider.effect(
    ExternalKey,
    Effect.gen(function* () {
      return {
        stables: ["externalKeyId", "geo"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.geo !== undefined && news.geo !== output.geo) {
            // The old one goes first, so the new one is not found by the same name.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const key =
            output !== undefined
              ? yield* observeKey(output.externalKeyId)
              : yield* findByName(name);
          if (key === undefined) return undefined;
          const attrs = toAttributes(key);
          // A registration has no metadata to stamp: one this stack has no
          // record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);
          const providerConfig = toWire(news.provider) as organizations.ExternalKeyProviderConfig;

          // Observe — the id in state, else the registration of this name.
          let key =
            output !== undefined
              ? yield* observeKey(output.externalKeyId)
              : yield* findByName(name);

          // Ensure
          if (key === undefined) {
            yield* session.note(`Registering external key ${name}...`);
            key = yield* organizations
              .createExternalKey({
                display_name: name,
                geo: news.geo,
                provider_config: providerConfig,
              })
              .pipe(asAdmin);
          }

          // Sync — the name and the key it points at, against what the API reports.
          const configured = Object.entries(providerConfig).every(([field, value]) =>
            jsonEqual(
              Object.entries(key?.provider_config ?? {}).find(([name]) => name === field)?.[1],
              value,
            ),
          );
          if (key.display_name !== name || !configured) {
            key = yield* organizations
              .updateExternalKey({
                external_key_id: key.id,
                display_name: name,
                provider_config: configured ? undefined : providerConfig,
              })
              .pipe(asAdmin);
          }
          return toAttributes(key);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations.deleteExternalKey({ external_key_id: output.externalKeyId }).pipe(
            Effect.catchTag("NotFound", () => confirmGone),
            asAdmin,
          );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(organizations.listExternalKeys.items({})).pipe(
            // `NotFound` for the whole list is an organization without
            // customer-managed keys: it has none to list.
            Effect.catchTag("NotFound", () => Effect.succeed([])),
            asAdmin,
          );
          return Array.from(all)
            .filter((key) => isGeneratedName(key.display_name))
            .map(toAttributes);
        }),
      };
    }),
  );
