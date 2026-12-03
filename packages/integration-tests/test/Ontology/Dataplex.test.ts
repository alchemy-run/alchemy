import * as GCP from "@alchemy.run/gcp";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyGCP from "@alchemy.run/ontology/GCP";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as dataplex from "@distilled.cloud/gcp/dataplex_v1";
import * as Effect from "effect/Effect";
import { withDataplexSlot } from "../GCP/Dataplex/quota.ts";
import { Balance, HeldBy, Overdrawn } from "./bank.ts";

const { test } = Test.make({ providers: GCP.providers() });

const termOf = (name: string) =>
  dataplex
    .getProjectsLocationsGlossariesTerms({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));

// A glossary's lifecycle is slow, and Dataplex throttles its writes.
test.provider.skipIf(!!process.env.FAST)(
  "an ontology's terms are the terms of a Dataplex glossary",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      class Small extends Ontology.Graph("Bank", {
        classes: [Overdrawn],
        properties: [HeldBy],
      }) {}
      class Smaller extends Ontology.Graph("Bank", { properties: [Balance] }) {}

      const first = yield* stack.deploy(
        OntologyGCP.Glossary(Small, {
          description: "What the bank's words mean.",
          location: "us-central1",
        }),
      );
      expect(Object.keys(first.terms).sort()).toEqual(
        ["Account", "Balance", "Customer", "HeldBy", "Overdrawn"].sort(),
      );
      const overdrawn = yield* termOf(first.terms.Overdrawn!.name);
      expect(overdrawn?.displayName).toEqual("Overdrawn");
      expect(overdrawn?.description).toContain(
        "EquivalentTo: Account and (Balance some integer[< 0])",
      );

      // A term the ontology no longer mentions is deleted.
      const second = yield* stack.deploy(
        OntologyGCP.Glossary(Smaller, {
          description: "What the bank's words mean.",
          location: "us-central1",
        }),
      );
      expect(Object.keys(second.terms).sort()).toEqual(["Account", "Balance"]);
      expect(yield* termOf(first.terms.Overdrawn!.name)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* termOf(second.terms.Balance!.name)).toBeUndefined();
    }).pipe(withDataplexSlot),
  { tags: ["provider:gcp", "provider:gcp:dataplex", "live"], timeout: 900_000 },
);
