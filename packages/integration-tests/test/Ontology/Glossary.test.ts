import * as AWS from "@alchemy.run/aws";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as glue from "@distilled.cloud/aws/glue";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Account, Balance, HeldBy, Overdrawn } from "./bank.ts";

const { test } = Test.make({ providers: AWS.providers() });

const termsOf = (glossaryId: string) =>
  glue.listGlossaryTerms.pages({ GlossaryIdentifier: glossaryId }).pipe(
    Stream.flatMap((page) => Stream.fromIterable(page.Items ?? [])),
    Stream.mapEffect((item) => glue.getGlossaryTerm({ Identifier: item.Id! })),
    Stream.runCollect,
    Effect.map((terms) =>
      Object.fromEntries(Array.from(terms).map((term) => [term.Name!, term] as const)),
    ),
  );

class Frozen extends Ontology.Class("Frozen", {
  description: "An account nothing may be withdrawn from.",
}).pipe(Ontology.subClassOf(Account)) {}

test.provider(
  "an ontology's terms are the terms of a Glue glossary",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The glossary's name is the account's: one per stage.
      const name = `bank-${stack.stage}`;
      class Small extends Ontology.Graph("Bank", {
        classes: [Overdrawn],
        properties: [HeldBy],
      }) {}
      class Grown extends Ontology.Graph("Bank", {
        classes: [Overdrawn, Frozen],
        properties: [Balance],
      }) {}

      const first = yield* stack.deploy(
        OntologyAWS.Glossary(Small, { name, description: "What the bank's words mean." }),
      );
      expect((yield* glue.getGlossary({ Identifier: first.glossaryId })).Name).toEqual(name);
      const published = yield* termsOf(first.glossaryId);
      expect(Object.keys(published).sort()).toEqual(
        ["Account", "Balance", "Customer", "HeldBy", "Overdrawn"].sort(),
      );
      expect(published.Overdrawn!.LongDescription).toEqual(Ontology.describe(Overdrawn));
      expect(published.Overdrawn!.LongDescription).toContain(
        "EquivalentTo: Account and (Balance some integer[< 0])",
      );
      expect(published.HeldBy!.LongDescription).toContain("Characteristics: Functional");

      // A term added to the ontology is added; one it no longer mentions is deleted.
      const second = yield* stack.deploy(
        OntologyAWS.Glossary(Grown, { name, description: "What the bank's words mean." }),
      );
      expect(second.glossaryId).toEqual(first.glossaryId);
      const republished = yield* termsOf(first.glossaryId);
      expect(Object.keys(republished).sort()).toEqual(
        ["Account", "Balance", "Frozen", "Overdrawn"].sort(),
      );
      expect(republished.Frozen!.ShortDescription).toEqual(
        "An account nothing may be withdrawn from.",
      );
      expect(republished.Overdrawn!.Id).toEqual(published.Overdrawn!.Id);

      yield* stack.destroy();
      expect(
        yield* glue.getGlossary({ Identifier: first.glossaryId }).pipe(
          Effect.as(true),
          Effect.catchTag("EntityNotFoundException", () => Effect.succeed(false)),
        ),
      ).toBe(false);
    }),
  { tags: ["provider:aws", "provider:aws:glue", "live"], timeout: 180_000 },
);
