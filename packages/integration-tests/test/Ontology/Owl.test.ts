import * as Ontology from "@alchemy.run/ontology";
import { describe, expect, it } from "@alchemy.run/test";
import * as Schema from "effect/Schema";
import { Account, Bank, Cents } from "./bank.ts";

describe("Ontology as OWL", { tags: ["unit"] }, () => {
  it("writes OWL 2 functional syntax, node for node", () => {
    const owl = Ontology.toFunctional(Bank).split("\n");
    expect(owl).toContain("Prefix(:=<https://acme.example/bank#>)");
    expect(owl).toContain("Ontology(<https://acme.example/bank>");
    expect(owl).toContain(
      'EquivalentClasses(:Overdrawn ObjectIntersectionOf(:Account DataSomeValuesFrom(:Balance DatatypeRestriction(xsd:integer xsd:maxExclusive "0"^^xsd:integer))))',
    );
    expect(owl).toContain(
      "EquivalentClasses(:PremiumCustomer ObjectIntersectionOf(:Customer ObjectMinCardinality(3 ObjectInverseOf(:HeldBy) :Account)))",
    );
    expect(owl).toContain(
      "SubClassOf(:SavingsAccount ObjectExactCardinality(1 :HeldBy :Customer))",
    );
    expect(owl).toContain("DisjointClasses(:SavingsAccount :CheckingAccount)");
    expect(owl).toContain("Declaration(DataProperty(:Balance))");
    expect(owl).toContain("FunctionalObjectProperty(:HeldBy)");
    expect(owl).toContain("ObjectPropertyRange(:HeldBy :Customer)");
    expect(owl).toContain(
      "SubObjectPropertyOf(ObjectPropertyChain(:TransferFrom :HeldBy) :SentBy)",
    );
  });

  it("writes Turtle", () => {
    const turtle = Ontology.toTurtle(Bank);
    expect(turtle).toContain("@prefix : <https://acme.example/bank#> .");
    expect(turtle).toContain(
      [
        ":HeldBy a owl:ObjectProperty, owl:FunctionalProperty ;",
        "    rdfs:domain :Account ;",
        "    rdfs:range :Customer .",
      ].join("\n"),
    );
    expect(turtle).toContain(
      [
        ":Overdrawn a owl:Class ;",
        "    owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( :Account [ a owl:Restriction ; owl:onProperty :Balance ; owl:someValuesFrom [ a rdfs:Datatype ; owl:onDatatype xsd:integer ; owl:withRestrictions ( [ xsd:maxExclusive 0 ] ) ] ] ) ] .",
      ].join("\n"),
    );
    expect(turtle).toContain(
      'owl:onProperty [ owl:inverseOf :HeldBy ] ; owl:minQualifiedCardinality "3"^^xsd:nonNegativeInteger ; owl:onClass :Account',
    );
    expect(turtle).toContain("owl:propertyChainAxiom ( :TransferFrom :HeldBy ) .");
  });

  it("writes individuals, literals and a term's own IRI", () => {
    const Status = Ontology.Property("Status", Account, Schema.Literals(["Open", "Closed"]));
    const Open = Ontology.Class("Open", {
      iri: "https://schema.example/Open",
      description: "Still in use.",
    }).pipe(Ontology.equivalentTo(Ontology.and(Account, Ontology.value(Status, "Open"))));
    const Pair = Ontology.Class("Pair").pipe(Ontology.equivalentTo(Ontology.oneOf("a-1", "a 2")));
    const owl = Ontology.toFunctional(
      Ontology.Graph("Small", { namespace: "https://acme.example/s/", classes: [Open, Pair] }),
    );
    expect(owl).toContain(
      'EquivalentClasses(<https://schema.example/Open> ObjectIntersectionOf(:Account DataHasValue(:Status "Open")))',
    );
    expect(owl).toContain(
      'AnnotationAssertion(rdfs:comment <https://schema.example/Open> "Still in use.")',
    );
    expect(owl).toContain('DataPropertyRange(:Status DataOneOf("Open" "Closed"))');
    expect(owl).toContain(
      "EquivalentClasses(:Pair ObjectOneOf(<https://acme.example/s/a-1> <https://acme.example/s/a%202>))",
    );
  });

  it("names the checks an export leaves out", () => {
    const Rounded = Ontology.Property("Rounded", Account, Cents.check(Schema.isMultipleOf(5)));
    const found = Ontology.unstated(Ontology.Graph("Small", { properties: [Rounded] }));
    expect(found.map(({ property }) => property)).toEqual(["Rounded"]);
    expect(found[0]!.checks).toHaveLength(1);
  });
});
