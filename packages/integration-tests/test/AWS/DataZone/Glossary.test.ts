import * as AWS from "@alchemy.run/aws";
import { Domain, Glossary, GlossaryTerm, Project } from "@alchemy.run/aws/DataZone";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as datazone from "@distilled.cloud/aws/datazone";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined || !Redacted.isRedacted(value) ? value : Redacted.value(value);

// A term that is gone, or whose domain is, is reported as either.
const findTerm = (domainId: string, termId: string) =>
  datazone
    .getGlossaryTerm({ domainIdentifier: domainId, identifier: termId })
    .pipe(
      Effect.catchTag(["ResourceNotFoundException", "AccessDeniedException"], () =>
        Effect.succeed(undefined),
      ),
    );

test.provider(
  "create a glossary and its terms, change them in place, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bank = (version: {
        readonly description: string;
        readonly overdrawn: { readonly name: string; readonly long: string };
        readonly savings: boolean;
      }) =>
        Effect.gen(function* () {
          const domain = yield* Domain("GlossaryDomain", {
            description: "alchemy datazone glossary test",
          });
          const project = yield* Project("GlossaryProject", { domainId: domain.domainId });
          const glossary = yield* Glossary("Bank", {
            domainId: domain.domainId,
            projectId: project.projectId,
            description: Redacted.make(version.description),
          });
          const account = yield* GlossaryTerm("Account", {
            domainId: domain.domainId,
            glossaryId: glossary.glossaryId,
            shortDescription: Redacted.make("Where a customer's money is kept."),
          });
          const overdrawn = yield* GlossaryTerm("Overdrawn", {
            domainId: domain.domainId,
            glossaryId: glossary.glossaryId,
            name: Redacted.make(version.overdrawn.name),
            shortDescription: Redacted.make("An account whose balance is below zero."),
            longDescription: Redacted.make(version.overdrawn.long),
            isA: [account.termId],
          });
          const savings = version.savings
            ? yield* GlossaryTerm("SavingsAccount", {
                domainId: domain.domainId,
                glossaryId: glossary.glossaryId,
              })
            : undefined;
          return {
            domainId: domain.domainId,
            glossaryId: glossary.glossaryId,
            glossaryName: glossary.name,
            accountId: account.termId,
            overdrawnId: overdrawn.termId,
            savingsId: savings?.termId,
          };
        });

      const v1 = {
        description: "What the bank's words mean.",
        overdrawn: { name: "Overdrawn", long: "Account and (Balance some integer[< 0])" },
        savings: true,
      };
      const created = yield* stack.deploy(bank(v1));
      const glossary = yield* datazone.getGlossary({
        domainIdentifier: created.domainId,
        identifier: created.glossaryId,
      });
      expect(text(glossary.name)).toEqual(created.glossaryName);
      expect(text(glossary.description)).toEqual(v1.description);
      expect(glossary.status).toEqual("ENABLED");
      const term = yield* findTerm(created.domainId, created.overdrawnId);
      expect(text(term?.name)).toEqual("Overdrawn");
      expect(text(term?.longDescription)).toEqual(v1.overdrawn.long);
      expect(term?.termRelations?.isA).toEqual([created.accountId]);
      expect(text((yield* findTerm(created.domainId, created.savingsId!))?.name)).toEqual(
        "SavingsAccount",
      );

      // Nothing changed: nothing to do.
      const unchanged = yield* stack.plan(bank(v1));
      expect(unchanged.resources.Bank!.action).toEqual("noop");
      expect(unchanged.resources.Account!.action).toEqual("noop");
      expect(unchanged.resources.Overdrawn!.action).toEqual("noop");

      // Descriptions and a term's name change in place; a term left out is deleted.
      const v2 = {
        description: "The bank's vocabulary.",
        overdrawn: { name: "In the red", long: v1.overdrawn.long },
        savings: false,
      };
      const updated = yield* stack.deploy(bank(v2));
      expect(updated.glossaryId).toEqual(created.glossaryId);
      expect(updated.overdrawnId).toEqual(created.overdrawnId);
      expect(
        text(
          (yield* datazone.getGlossary({
            domainIdentifier: created.domainId,
            identifier: created.glossaryId,
          })).description,
        ),
      ).toEqual(v2.description);
      const renamed = yield* findTerm(created.domainId, created.overdrawnId);
      expect(text(renamed?.name)).toEqual("In the red");
      // What was not asked to change is as it was.
      expect(text(renamed?.shortDescription)).toEqual("An account whose balance is below zero.");
      expect(renamed?.termRelations?.isA).toEqual([created.accountId]);
      expect(yield* findTerm(created.domainId, created.savingsId!)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findTerm(created.domainId, created.overdrawnId)).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:datazone", "live"], timeout: 600_000 },
);
