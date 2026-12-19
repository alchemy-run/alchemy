import * as AWS from "@alchemy.run/aws";
import { Asset, Glossary, GlossaryTerm, GlossaryTermAssociation } from "@alchemy.run/aws/Glue";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as glue from "@distilled.cloud/aws/glue";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const getAsset = (assetId: string) =>
  glue
    .getAsset({ Identifier: assetId })
    .pipe(Effect.catchTag("EntityNotFoundException", () => Effect.succeed(undefined)));

const getTerm = (termId: string) =>
  glue
    .getGlossaryTerm({ Identifier: termId })
    .pipe(Effect.catchTag("EntityNotFoundException", () => Effect.succeed(undefined)));

const uriOf = (asset: glue.GetAssetOutput | undefined) =>
  (JSON.parse(asset?.Forms?.["amazon::ReferenceLink"]?.Content ?? "{}") as { uri?: string }).uri;

const TERMS = ["Overdrawn", "Account", "Customer"] as const;
type TermName = (typeof TERMS)[number];

const ledger = (given: {
  readonly name?: string;
  readonly description?: string;
  readonly uri: string;
  readonly terms: ReadonlyArray<TermName>;
  /** The terms the glossary declares. @default all of them */
  readonly declared?: ReadonlyArray<TermName>;
}) =>
  Effect.gen(function* () {
    const glossary = yield* Glossary("Bank", {});
    const termIds = {} as Record<TermName, GlossaryTerm["termId"]>;
    for (const name of given.declared ?? TERMS) {
      termIds[name] = (yield* GlossaryTerm(name, { glossary: glossary.glossaryId })).termId;
    }
    const guide = yield* Asset("LedgerGuide", {
      type: "amazon::ReferenceLink",
      name: given.name,
      description: given.description,
      forms: { "amazon::ReferenceLink": { uri: given.uri } },
    });
    const attached = yield* GlossaryTermAssociation("LedgerGuideTerms", {
      asset: guide.assetId,
      terms: given.terms.map((name) => termIds[name]),
    });
    return { guide, attached, termIds };
  });

test.provider(
  "create an asset, attach terms, update both, search, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const v1 = {
        description: "How to query the ledger tables.",
        uri: "s3://alchemy-docs/guides/ledger.md",
        terms: ["Overdrawn", "Account"],
      } as const;
      const created = yield* stack.deploy(ledger(v1));
      const assetId = created.guide.assetId;
      expect(created.guide.type).toEqual("amazon::ReferenceLink");
      // An asset is named after its logical id unless told otherwise.
      expect(created.guide.name).toEqual("LedgerGuide");
      expect(created.attached.assetId).toEqual(assetId);

      const asset = yield* getAsset(assetId);
      expect(asset?.Name).toEqual("LedgerGuide");
      expect(asset?.Description).toEqual(v1.description);
      expect(asset?.AssetTypeId).toEqual("amazon::ReferenceLink");
      expect(uriOf(asset)).toEqual(v1.uri);
      expect([...(asset?.GlossaryTerms ?? [])].sort()).toEqual(
        [created.termIds.Overdrawn, created.termIds.Account].sort(),
      );

      // Nothing changed: nothing to do.
      const unchanged = yield* stack.plan(ledger(v1));
      expect(unchanged.resources.LedgerGuide!.action).toEqual("noop");
      expect(unchanged.resources.LedgerGuideTerms!.action).toEqual("noop");

      // A term attached by something else is not this association's to detach.
      yield* glue.associateGlossaryTerms({
        AssetIdentifier: assetId,
        GlossaryTermIdentifiers: [created.termIds.Customer],
      });

      // The asset is rewritten in place and keeps its terms; the association
      // attaches nothing new and detaches the one it no longer lists.
      const v2 = {
        name: "Ledger guide",
        uri: "s3://alchemy-docs/guides/ledger-v2.md",
        terms: ["Overdrawn"],
      } as const;
      const updated = yield* stack.deploy(ledger(v2));
      expect(updated.guide.assetId).toEqual(assetId);
      expect(updated.guide.description).toBeUndefined();
      const rewritten = yield* getAsset(assetId);
      expect(rewritten?.Name).toEqual("Ledger guide");
      expect(rewritten?.Description).toBeUndefined();
      expect(uriOf(rewritten)).toEqual(v2.uri);
      expect([...(rewritten?.GlossaryTerms ?? [])].sort()).toEqual(
        [created.termIds.Overdrawn, created.termIds.Customer].sort(),
      );

      // The catalog's search finds the asset by its name, within a minute.
      const found = yield* glue.searchAssets({ SearchText: "Ledger guide" }).pipe(
        Effect.map((page) => (page.Items ?? []).find((item) => item.Id === assetId)),
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (item) => item !== undefined,
          times: 18,
        }),
      );
      expect(found?.Name).toEqual("Ledger guide");
      expect(found?.AssetTypeId).toEqual("amazon::ReferenceLink");

      // Deleting a term leaves its id on the asset: Glue does not detach it.
      yield* stack.deploy(ledger({ ...v2, declared: ["Overdrawn", "Account"] }));
      expect(yield* getTerm(created.termIds.Customer)).toBeUndefined();
      expect((yield* getAsset(assetId))?.GlossaryTerms).toContain(created.termIds.Customer);

      // Glue refuses every other change to the asset's terms while that id is
      // there. Removing the association detaches the deleted term's id first,
      // then its own term.
      yield* stack.deploy(
        Effect.gen(function* () {
          yield* Glossary("Bank", {});
          yield* Asset("LedgerGuide", {
            type: "amazon::ReferenceLink",
            name: v2.name,
            forms: { "amazon::ReferenceLink": { uri: v2.uri } },
          });
        }),
      );
      expect((yield* getAsset(assetId))?.GlossaryTerms).toEqual([]);

      yield* stack.destroy();
      expect(yield* getAsset(assetId)).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:glue", "live"], timeout: 240_000 },
);
