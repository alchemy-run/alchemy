import * as Ontology from "@alchemy.run/ontology";
import * as OntologySql from "@alchemy.run/ontology/Sql";
import { describe, expect, it } from "@alchemy.run/test";
import * as Schema from "effect/Schema";
import {
  Account,
  Balance,
  Bank,
  Cents,
  Customer,
  HeldBy,
  Negative,
  Overdrawn,
  PremiumCustomer,
  SavingsAccount,
  SentBy,
  TransferFrom,
} from "./bank.ts";

describe("Ontology expressions", { tags: ["unit"] }, () => {
  it("a combinator takes its subject first, or last through pipe", () => {
    const first = Ontology.and(Account, Ontology.some(Balance, Negative));
    const piped = Ontology.toClass(Account).pipe(
      Ontology.and(Balance.pipe(Ontology.some(Negative))),
    );
    expect(Ontology.toManchester(first)).toBe("Account and (Balance some integer[< 0])");
    expect(Ontology.toManchester(piped)).toBe(Ontology.toManchester(first));
  });

  it("nodes are named after the OWL nodes they stand for", () => {
    const expression = Ontology.and(Account, Ontology.some(Balance, Negative));
    expect(expression._tag).toBe("IntersectionOf");
    expect(expression.operands.map((operand) => operand._tag)).toEqual(["Class", "SomeValuesFrom"]);
    expect(Ontology.min(Ontology.inverse(HeldBy), 3, Account)._tag).toBe("MinCardinality");
    expect(Ontology.inverse(HeldBy)._tag).toBe("InverseOf");
    expect(Ontology.compose(TransferFrom, HeldBy)._tag).toBe("PropertyChain");
  });

  it("nested intersections are one intersection, and an inverse of an inverse is the property", () => {
    const three = Ontology.and(Ontology.and(Account, Overdrawn), SavingsAccount);
    expect(three.operands).toHaveLength(3);
    expect(Ontology.toManchester(Ontology.inverse(Ontology.inverse(HeldBy)))).toBe("HeldBy");
  });

  it("a class declared from a term is the term, whatever the class is called", () => {
    class Owes extends Ontology.Property("Balance", Account, Cents).pipe(Ontology.functional) {}
    class InTheRed extends Ontology.Class("Overdrawn").pipe(
      Ontology.equivalentTo(Ontology.and(Account, Ontology.some(Owes, Negative))),
    ) {}
    class Ledger extends Ontology.Graph("Bank", { classes: [InTheRed] }) {}

    expect(Ontology.describe(InTheRed)).toBe(
      "Class: Overdrawn\n    EquivalentTo: Account and (Balance some integer[< 0])",
    );
    expect(Ontology.describe(Owes.pipe(Ontology.transitive))).toContain(
      "Characteristics: Functional, Transitive",
    );
    expect([...Ledger.properties.keys()]).toEqual(["Balance"]);
    expect([...Ledger.classes.keys()]).toEqual(["Overdrawn", "Account"]);
    // The same terms as values give the same query.
    const balance = Ontology.Property("Balance", Account, Cents).pipe(Ontology.functional);
    const overdrawn = Ontology.Class("Overdrawn").pipe(
      Ontology.equivalentTo(Ontology.and(Account, Ontology.some(balance, Negative))),
    );
    const ledger = Ontology.Graph("Bank", { classes: [overdrawn] });
    expect(OntologySql.select(Ledger, InTheRed, "sqlite")).toBe(
      OntologySql.select(ledger, overdrawn, "sqlite"),
    );
    expect(OntologySql.select(Ledger, InTheRed, "sqlite")).toContain('"balance"');

    const evaluation = Ontology.evaluate(Ledger, {
      pairs: (property) => (property === "Balance" ? [["a-1", -5]] : []),
      individuals: () => [],
    });
    expect(evaluation.members(InTheRed)).toEqual(["a-1"]);
    expect(evaluation.values(Owes, "a-1")).toEqual([-5]);
  });

  it("your own combinator is a function", () => {
    const heldByA = <C extends Ontology.ClassInput<any>>(c: C) =>
      Ontology.some(HeldBy, c as unknown as typeof Customer);
    const atLeast =
      (n: number) =>
      <D, R>(property: Ontology.PropertyExpression<D, R>) =>
        Ontology.min(property, n);
    expect(Ontology.toManchester(Ontology.and(Account, heldByA(PremiumCustomer)))).toBe(
      "Account and (HeldBy some PremiumCustomer)",
    );
    expect(Ontology.toManchester(Ontology.inverse(HeldBy).pipe(atLeast(5)))).toBe(
      "inverse (HeldBy) min 5",
    );
  });

  it("a filler outside the property's range is a type error", () => {
    // @ts-expect-error Balance ranges over cents, not customers
    Ontology.some(Balance, Customer);
    // @ts-expect-error HeldBy ranges over customers, not accounts
    Ontology.some(HeldBy, Account);
    // @ts-expect-error a customer id is not an amount
    Ontology.value(Balance, "c-1");
    Ontology.some(HeldBy, PremiumCustomer);
    Ontology.value(Balance, 10);
  });

  it("describes a term as a Manchester frame", () => {
    expect(Ontology.describe(Overdrawn)).toBe(
      ["Class: Overdrawn", "    EquivalentTo: Account and (Balance some integer[< 0])"].join("\n"),
    );
    expect(Ontology.describe(SavingsAccount)).toBe(
      [
        "Class: SavingsAccount",
        "    SubClassOf: Account, HeldBy exactly 1 Customer, Balance only integer[>= 0]",
        "    DisjointWith: CheckingAccount",
      ].join("\n"),
    );
    expect(Ontology.describe(SentBy)).toBe(
      [
        "ObjectProperty: SentBy",
        "    Domain: Transfer",
        "    Range: Customer",
        "    SubPropertyChain: TransferFrom o HeldBy",
      ].join("\n"),
    );
    expect(Ontology.describe(Balance)).toBe(
      [
        "DataProperty: Balance",
        "    Domain: Account",
        "    Range: integer",
        "    Characteristics: Functional",
      ].join("\n"),
    );
  });

  it("reads an Effect Schema as an OWL data range", () => {
    expect(Ontology.dataRangeOf(Negative)).toEqual({
      datatype: "xsd:integer",
      facets: [{ facet: "maxExclusive", value: 0 }],
      oneOf: undefined,
      unstated: [],
    });
    expect(Ontology.dataRangeOf(Schema.Literals(["bug", "feature"])).oneOf).toEqual([
      "bug",
      "feature",
    ]);
    expect(
      Ontology.dataRangeOf(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })))
        .facets,
    ).toEqual([
      { facet: "minInclusive", value: 0 },
      { facet: "maxInclusive", value: 1 },
    ]);
    // A check that is no XSD facet is reported, not dropped silently.
    expect(Ontology.dataRangeOf(Cents.check(Schema.isMultipleOf(5))).unstated).toHaveLength(1);
  });

  it("gathers every term an expression mentions", () => {
    expect([...Bank.classes.keys()].sort()).toEqual([
      "Account",
      "CheckingAccount",
      "Customer",
      "Overdrawn",
      "PremiumCustomer",
      "SavingsAccount",
      "Transfer",
    ]);
    expect([...Bank.properties.keys()].sort()).toEqual([
      "Balance",
      "HeldBy",
      "SentBy",
      "TransferFrom",
    ]);
    expect(Ontology.iriOf(Bank, Overdrawn)).toBe("https://acme.example/bank#Overdrawn");
  });
});
