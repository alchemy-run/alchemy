import * as AWS from "@alchemy.run/aws";
import { Domain, Project } from "@alchemy.run/aws/DataZone";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as datazone from "@distilled.cloud/aws/datazone";
import * as glue from "@distilled.cloud/aws/glue";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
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

test.provider(
  "an ontology's terms are the terms of a DataZone glossary",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      class Small extends Ontology.Graph("Bank", {
        classes: [Overdrawn],
        properties: [HeldBy],
      }) {}
      class Grown extends Ontology.Graph("Bank", {
        classes: [Overdrawn, Frozen],
        properties: [Balance],
      }) {}
      const publish = (ontology: typeof Small | typeof Grown) =>
        Effect.gen(function* () {
          const domain = yield* Domain("OntologyDomain", {
            description: "alchemy ontology glossary test",
          });
          const project = yield* Project("OntologyProject", { domainId: domain.domainId });
          const glossary = yield* OntologyAWS.DataZoneGlossary(ontology, {
            domainId: domain.domainId,
            projectId: project.projectId,
            description: Redacted.make("What the bank's words mean."),
          });
          return { domainId: domain.domainId, glossaryId: glossary.glossaryId };
        });
      const text = (value: string | Redacted.Redacted<string> | undefined) =>
        value === undefined || !Redacted.isRedacted(value) ? value : Redacted.value(value);
      // DataZone's search follows a write by a few seconds.
      const termsOf = (domainId: string, glossaryId: string, count: number) =>
        datazone
          .search({ domainIdentifier: domainId, searchScope: "GLOSSARY_TERM", maxResults: 50 })
          .pipe(
            Effect.map((found) =>
              Object.fromEntries(
                (found.items ?? [])
                  .flatMap((item) => (item.glossaryTermItem ? [item.glossaryTermItem] : []))
                  .filter((term) => term.glossaryId === glossaryId)
                  .map((term) => [text(term.name)!, term] as const),
              ),
            ),
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (terms) => Object.keys(terms).length === count,
              times: 20,
            }),
          );

      const first = yield* stack.deploy(publish(Small));
      const glossary = yield* datazone.getGlossary({
        domainIdentifier: first.domainId,
        identifier: first.glossaryId,
      });
      expect(text(glossary.name)).toEqual("Bank");
      expect(text(glossary.description)).toEqual("What the bank's words mean.");
      const published = yield* termsOf(first.domainId, first.glossaryId, 5);
      expect(Object.keys(published).sort()).toEqual(
        ["Account", "Balance", "Customer", "HeldBy", "Overdrawn"].sort(),
      );
      const overdrawn = yield* datazone.getGlossaryTerm({
        domainIdentifier: first.domainId,
        identifier: published.Overdrawn!.id,
      });
      expect(text(overdrawn.longDescription)).toEqual(Ontology.describe(Overdrawn));

      // A term added to the ontology is added; one it no longer mentions is deleted.
      const second = yield* stack.deploy(publish(Grown));
      expect(second.glossaryId).toEqual(first.glossaryId);
      const republished = yield* termsOf(first.domainId, first.glossaryId, 4);
      expect(Object.keys(republished).sort()).toEqual(
        ["Account", "Balance", "Frozen", "Overdrawn"].sort(),
      );
      expect(republished.Overdrawn!.id).toEqual(published.Overdrawn!.id);
      const frozen = yield* datazone.getGlossaryTerm({
        domainIdentifier: first.domainId,
        identifier: republished.Frozen!.id,
      });
      expect(text(frozen.shortDescription)).toEqual("An account nothing may be withdrawn from.");

      // Deployed again unchanged, nothing is to be done.
      const plan = yield* stack.plan(publish(Grown));
      expect(
        Object.values(plan.resources)
          .filter((node) => node.action !== "noop")
          .map((node) => node.action),
      ).toEqual([]);

      yield* stack.destroy();
      expect(
        yield* datazone.getDomain({ identifier: first.domainId }).pipe(
          Effect.map((domain) => domain.status !== "DELETED" && domain.status !== "DELETING"),
          Effect.catchTag(["ResourceNotFoundException", "AccessDeniedException"], () =>
            Effect.succeed(false),
          ),
        ),
      ).toBe(false);
    }),
  { tags: ["provider:aws", "provider:aws:datazone", "live"], timeout: 600_000 },
);
