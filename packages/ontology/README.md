# @alchemy.run/ontology

OWL-level ontology modeling on Effect Schema. Classes and properties are plain values, composed with combinators named after OWL's Manchester syntax, evaluated closed-world over a store, and exported as OWL 2.

```ts
import * as Ontology from "@alchemy.run/ontology";

export class HeldBy extends Ontology.Property("HeldBy", Account, Customer).pipe(Ontology.functional) {}
export class Balance extends Ontology.Property("Balance", Account, Cents) {}

export class Overdrawn extends Ontology.Class("Overdrawn").pipe(
  Ontology.equivalentTo(
    Ontology.and(Account, Ontology.some(Balance, Cents.check(Schema.isLessThan(0)))),
  ),
) {}

export class BankOntology extends Ontology.Graph("Bank", {
  namespace: "https://acme.example/bank#",
  classes: [Overdrawn],
  properties: [HeldBy, Balance],
}) {}
```

A class is an aggregate of `@alchemy.run/domain`, an Effect Schema, or an expression over them. The store that holds an ontology's facts is a Layer:

```ts
const store = yield* BankOntology.Store;
yield* store.assert(Balance, accountId, -20);
yield* store.members(Overdrawn);

program.pipe(Effect.provide(Ontology.MemoryStore(BankOntology)));
```

`@alchemy.run/ontology/Facts` keeps an ontology's store up to date from a Domain model's events, and `@alchemy.run/ontology/Mention` gives an `AI.Process` tools that read it as whoever the session acts for.
