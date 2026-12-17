/**
 * OWL-level ontology modeling on Effect Schema.
 *
 * ```typescript
 * import * as Ontology from "@alchemy.run/ontology";
 * ```
 *
 * @module
 */
export {
  and,
  disjointWith,
  equivalentTo,
  exactly,
  make as Class,
  max,
  min,
  not,
  oneOf,
  only,
  or,
  self,
  some,
  subClassOf,
  value,
} from "./Class.ts";
export { dataRangeOf, type DataRange, type Facet } from "./Datatype.ts";
export { evaluate, kindsOf, type Evaluation, type Facts, type Violation } from "./Evaluate.ts";
export {
  domainOf,
  isClass,
  isDataProperty,
  isProperty,
  rangeOf,
  toClass,
  type AggregateLike,
  type Annotations,
  type Characteristic,
  type ClassExpression,
  type ClassInput,
  type IndividualOf,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
} from "./Expression.ts";
export { describe, toManchester } from "./Manchester.ts";
export { toFunctional, toTurtle, unstated } from "./Owl.ts";
export {
  asymmetric,
  compose,
  functional,
  inverse,
  inverseFunctional,
  inverseOf,
  irreflexive,
  make as Property,
  on,
  retractOn,
  subPropertyOf,
  superPropertyOf,
  symmetric,
  transitive,
} from "./Property.ts";
export { has, members, NotReadable, pairs, subjects, values } from "./Read.ts";
export { type Change, MemoryStore, NotListable, StoreError, type Store } from "./Store.ts";
export {
  iriOf,
  make as Graph,
  readable,
  type Ontology,
  type Readable,
  type StoreKey,
  type Terms,
} from "./Vocabulary.ts";
