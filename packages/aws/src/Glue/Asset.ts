import * as glue from "@distilled.cloud/aws/glue";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { stableStringify } from "alchemy/Util/stable";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { retryWhileConcurrentModification } from "./internal.ts";

export interface AssetProps {
  /**
   * The asset's identifier, unique in the account and region: letters,
   * digits and `- : / . _ *`, up to 1087 characters. Changing it replaces
   * the asset.
   *
   * An ARN is not accepted. Glue itself owns the asset of an AWS resource,
   * such as a table.
   * @default a generated physical name
   */
  identifier?: string;
  /**
   * The id of the asset type, which decides the forms the asset carries:
   * `amazon::ReferenceLink` for a pointer to content elsewhere,
   * `amazon::Skill` for a description of how to use data. Changing it
   * replaces the asset.
   */
  type: string;
  /**
   * The asset's name, shown in search results, up to 256 characters.
   * @default the resource's logical id
   */
  name?: string;
  /**
   * What the asset is, up to 2048 characters. Search matches it. Leaving it
   * out removes the description.
   */
  description?: string;
  /**
   * The asset's metadata: one JSON document per form, keyed by the id of
   * the form type (`amazon::ReferenceLink` takes `{ uri }`). A form left out
   * is removed.
   * @default {}
   */
  forms?: Record<string, Record<string, unknown>>;
}

export interface Asset extends Resource<
  "AWS.Glue.Asset",
  AssetProps,
  {
    /** The asset's identifier. Glossary terms are attached to it. */
    assetId: string;
    /** The id of the asset's type. */
    type: string;
    /** The asset's name. */
    name: string;
    /** The asset's description, as observed. */
    description: string | undefined;
  },
  {},
  Providers
> {}

/**
 * An asset in the AWS Glue Data Catalog: something the catalog's search can
 * find, described by a name, a description and the forms of its asset type.
 * Glossary terms attach to it with `AWS.Glue.GlossaryTermAssociation`.
 *
 * This resource is for the assets you write yourself, such as a reference
 * link or a skill. Glue creates the asset of a table once catalog discovery
 * is turned on for the account, under the table's ARN, and refuses to let
 * anything else write or delete it.
 *
 * An asset carries no tags, so one that already exists under the same
 * identifier is never taken over unless the deploy runs with `--adopt`.
 * ### Creating Assets
 * **Example:** A reference link to a guide
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const guide = yield* AWS.Glue.Asset("LedgerGuide", {
 *   type: "amazon::ReferenceLink",
 *   description: "How to query the ledger tables.",
 *   forms: {
 *     "amazon::ReferenceLink": { uri: "s3://docs/guides/ledger.md" },
 *   },
 * });
 * ```
 *
 * **Example:** An asset under an identifier you choose
 * ```typescript
 * yield* AWS.Glue.Asset("LedgerGuide", {
 *   identifier: "guides/ledger",
 *   name: "Ledger guide",
 *   type: "amazon::ReferenceLink",
 *   forms: {
 *     "amazon::ReferenceLink": { uri: "s3://docs/guides/ledger.md" },
 *   },
 * });
 * ```
 *
 * ### Attaching glossary terms
 * **Example:** Say what the guide is about
 * ```typescript
 * yield* AWS.Glue.GlossaryTermAssociation("LedgerGuideTerms", {
 *   asset: guide.assetId,
 *   terms: [overdrawn.termId],
 * });
 * ```
 *
 * @resource
 */
export const Asset = Resource<Asset>("AWS.Glue.Asset");

/** An asset that was just written could not be read back. */
class AssetMissing extends Data.TaggedError("AWS.Glue.AssetMissing")<{
  readonly message: string;
}> {}

/** A form's content, as stored by Glue, was not JSON. */
class AssetFormNotJson extends Data.TaggedError("AWS.Glue.AssetFormNotJson")<{
  readonly message: string;
}> {}

/** The form Glue keeps on every asset, holding its name and description. */
const RESOURCE_FORM = "catalog::Resource";

export const AssetProvider = () =>
  Provider.effect(
    Asset,
    Effect.gen(function* () {
      const createIdentifier = Effect.fn(function* (
        id: string,
        props: { identifier?: string | undefined },
      ) {
        return props.identifier ?? (yield* createPhysicalName({ id, maxLength: 255 }));
      });

      const byId = (assetId: string) =>
        glue
          .getAsset({ Identifier: assetId })
          .pipe(Effect.catchTag("EntityNotFoundException", () => Effect.undefined));

      const attrsOf = (asset: glue.GetAssetOutput) => ({
        assetId: asset.Id,
        type: asset.AssetTypeId,
        name: asset.Name ?? asset.Id,
        description: asset.Description || undefined,
      });

      // The forms an asset carries, in a shape that compares by content.
      const observedForms = Effect.fn(function* (asset: glue.GetAssetOutput) {
        const forms: Record<string, unknown> = {};
        for (const [key, form] of Object.entries(asset.Forms ?? {})) {
          if (key === RESOURCE_FORM) continue;
          forms[key] = yield* Effect.try({
            try: () => JSON.parse(form?.Content ?? "{}") as unknown,
            catch: () =>
              new AssetFormNotJson({ message: `Form ${key} of ${asset.Id} is not JSON.` }),
          });
        }
        return stableStringify(forms);
      });

      return Asset.Provider.of({
        stables: ["assetId", "type"],

        // Glue has no call that lists every asset: its search needs a text or
        // a filter to match.
        list: () => Effect.succeed([]),

        read: Effect.fn(function* ({ id, olds, output }) {
          if (output !== undefined) {
            const found = yield* byId(output.assetId);
            return found === undefined ? undefined : attrsOf(found);
          }
          // Nothing marks an asset as ours: one found by identifier alone is not.
          const found = yield* byId(yield* createIdentifier(id, olds ?? {}));
          return found === undefined ? undefined : Unowned(attrsOf(found));
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          if (news.identifier !== olds.identifier) {
            const oldId = yield* createIdentifier(id, olds);
            const newId = yield* createIdentifier(id, news);
            if (oldId !== newId) return { action: "replace" } as const;
          }
          if (olds.type !== news.type) return { action: "replace" } as const;
          // name, description and forms are written in place
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const assetId = output?.assetId ?? (yield* createIdentifier(id, news));
          const name = news.name ?? id;
          const forms = news.forms ?? {};

          // 1. OBSERVE
          let found = yield* byId(assetId);

          // 2. ENSURE + 3. SYNC — PutAsset writes the whole asset, creating it
          // when it is missing, and keeps the glossary terms attached to it.
          if (
            found === undefined ||
            found.Name !== name ||
            (found.Description || undefined) !== (news.description || undefined) ||
            (yield* observedForms(found)) !== stableStringify(forms)
          ) {
            yield* glue
              .putAsset({
                AssetTypeIdentifier: news.type,
                Identifier: assetId,
                Name: name,
                Description: news.description,
                Forms: Object.fromEntries(
                  Object.entries(forms).map(([key, content]) => [
                    key,
                    { FormTypeIdentifier: key, Content: JSON.stringify(content) },
                  ]),
                ),
              })
              .pipe(retryWhileConcurrentModification);
            found = yield* byId(assetId);
          }
          if (found === undefined) {
            return yield* Effect.die(
              new AssetMissing({ message: `${assetId} could not be read back from Glue.` }),
            );
          }

          yield* session.note(assetId);
          return attrsOf(found);
        }),

        delete: Effect.fn(function* ({ output }) {
          // Deleting an asset that is gone succeeds.
          yield* glue
            .deleteAsset({ Identifier: output.assetId })
            .pipe(retryWhileConcurrentModification);
        }),
      });
    }),
  );
