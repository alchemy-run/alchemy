/**
 * An ontology's facts from a `@alchemy.run/domain` model: say which event
 * states each property, and a projection keeps the ontology's store up to
 * date.
 *
 * ```typescript
 * import * as Facts from "@alchemy.run/ontology/Facts";
 * ```
 *
 * @module
 */
import type * as Aggregate from "@alchemy.run/domain/Aggregate";
import type * as Event from "@alchemy.run/domain/Event";
import * as DomainProjection from "@alchemy.run/domain/Projection";
import type * as View from "@alchemy.run/domain/View";
import * as Effect from "effect/Effect";
import { dual } from "effect/Function";
import type { NamedProperty } from "./Expression.ts";
import { withSource } from "./Property.ts";
import type { Ontology, StoreKey } from "./Vocabulary.ts";

/** A property's value is stated by an event of the aggregate it is a property of. */
interface AssertedBy {
  readonly _tag: "AssertedBy";
  readonly event: Event.Any;
  readonly value: (event: never) => unknown;
}

/** A property's value is read from the state of a view keyed by what it is a property of. */
interface ReadFrom {
  readonly _tag: "ReadFrom";
  readonly view: View.Any;
  readonly value: (state: never) => unknown;
}

type Source = AssertedBy | ReadFrom;

const isSource = (u: unknown): u is Source =>
  typeof u === "object" &&
  u !== null &&
  ((u as Source)._tag === "AssertedBy" || (u as Source)._tag === "ReadFrom");

type AnyProperty = NamedProperty<string, any, any>;

/** Refuses a value that is not of the property's range. */
type Fits<P extends AnyProperty, V> = [Exclude<V, undefined>] extends [P["Range"]]
  ? unknown
  : never;

/**
 * An event states the property: the aggregate instance that recorded it has
 * the value `value` returns, or no value when it returns `undefined`. The
 * event must be one of the aggregate the property is a property of.
 *
 * **Example:** Opening an account says who holds it; closing it takes that back
 * ```typescript
 * export const HeldBy = Ontology.Property("HeldBy", Account, Customer).pipe(
 *   Ontology.functional,
 *   Facts.assertedBy(AccountOpened, (event) => event.customerId),
 *   Facts.assertedBy(AccountClosed, () => undefined),
 * );
 * ```
 */
export const assertedBy: {
  <E extends Event.Any, V>(
    event: E,
    value: (event: InstanceType<E>) => V,
  ): <P extends AnyProperty>(self: P & Fits<P, V>) => P;
  <P extends AnyProperty, E extends Event.Any, V>(
    self: P,
    event: E,
    value: ((event: InstanceType<E>) => V) & Fits<P, V>,
  ): P;
} = dual(3, (self: AnyProperty, event: Event.Any, value: (event: never) => unknown) =>
  withSource(self, { _tag: "AssertedBy", event, value } satisfies AssertedBy),
);

/**
 * The property is read from a view's state: after each event the view
 * emits, the view's key has the value `value` returns of its state, or no
 * value when it returns `undefined`. Use it for what must be computed, such
 * as a total.
 *
 * A view that declares its own `events` is read only when it emits one.
 *
 * **Example:** An account's outflow today, from the view that sums it
 * ```typescript
 * export const OutflowToday = Ontology.Property("OutflowToday", Account, Cents).pipe(
 *   Ontology.functional,
 *   Facts.readFrom(DailyOutflow, (state) => state.total),
 * );
 * ```
 */
export const readFrom: {
  <W extends View.Any, V>(
    view: W,
    value: (state: View.StateOf<W>) => V,
  ): <P extends AnyProperty>(self: P & Fits<P, V>) => P;
  <P extends AnyProperty, W extends View.Any, V>(
    self: P,
    view: W,
    value: ((state: View.StateOf<W>) => V) & Fits<P, V>,
  ): P;
} = dual(3, (self: AnyProperty, view: View.Any, value: (state: never) => unknown) =>
  withSource(self, { _tag: "ReadFrom", view, value } satisfies ReadFrom),
);

type KeyOf<S> = S extends Aggregate.Any ? S : S extends View.Any ? View.KeyOf<S> : never;

/** A projection that states an ontology's properties from one aggregate or view. */
export type FactsProjection<
  Name extends string = string,
  S extends Aggregate.Any | View.Any = Aggregate.Any | View.Any,
> = DomainProjection.ProjectionClass<
  Name,
  readonly [S],
  KeyOf<S>,
  ReadonlyArray<Event.Any>,
  readonly []
> & {
  /** The properties the projection states. */
  readonly properties: ReadonlyArray<AnyProperty>;
  /** Where each property's values come from, of this projection's source. */
  readonly sources: () => ReadonlyArray<{
    readonly property: AnyProperty;
    readonly source: Source;
  }>;
};

/** The events a view hands on: the ones it declares, or else every one it applies. */
const emittedBy = (view: View.Any): ReadonlyArray<Event.Any> => {
  const declared = view.definition.events ?? [];
  if (declared.length > 0) return declared;
  const applied = new Set(Object.keys(view.definition.evolve ?? {}));
  const from = (source: Aggregate.Any | View.Any): ReadonlyArray<Event.Any> =>
    source.kind === "Aggregate" ? source.definition.events : emittedBy(source);
  return view.definition.from.flatMap(from).filter((event) => applied.has(event.tag));
};

/**
 * A projection that keeps properties up to date from one aggregate, or one
 * view: for each event, it states the value each property's `assertedBy` or
 * `readFrom` gives. List it in the model's `projections`, and provide its
 * Layer with `Facts.toLayer`.
 *
 * **Example:** The facts an account's events state
 * ```typescript
 * export class AccountFacts extends Facts.Projection("AccountFacts", {
 *   from: Account,
 *   properties: [HeldBy, Balance],
 * }) {}
 *
 * export const AccountFactsLive = Facts.toLayer(AccountFacts, BankOntology);
 * ```
 */
export const Projection = <const Name extends string, S extends Aggregate.Any | View.Any>(
  name: Name,
  given: { readonly from: S; readonly properties: ReadonlyArray<AnyProperty> },
): FactsProjection<Name, S> => {
  const { from, properties } = given;
  // A property may also be stated by other aggregates: only this source's are read here.
  const sources = () =>
    properties.flatMap((property) =>
      property.sources
        .filter(isSource)
        .flatMap((source) =>
          (
            source._tag === "ReadFrom"
              ? source.view === (from as unknown)
              : from.kind === "Aggregate" && from.definition.events.includes(source.event)
          )
            ? [{ property, source }]
            : [],
        ),
    );
  const projection = DomainProjection.make(name, () => ({
    from: [from],
    key: (from.kind === "Aggregate" ? from : from.definition.key) as never,
    on:
      from.kind === "Aggregate"
        ? [
            ...new Set(
              sources().flatMap(({ source }) =>
                source._tag === "AssertedBy" ? [source.event] : [],
              ),
            ),
          ]
        : emittedBy(from),
  })) as unknown as FactsProjection<Name, S>;
  return Object.assign(projection, { properties, sources });
};

/**
 * The Layer of a `Facts.Projection`: it writes to the ontology's store,
 * which the Layer requires.
 */
export const toLayer = <
  P extends DomainProjection.Any & {
    readonly sources: FactsProjection["sources"];
    readonly toLayer: (build: never) => unknown;
  },
  Name extends string,
>(
  projection: P,
  ontology: Ontology<Name, any>,
) =>
  (projection as unknown as FactsProjection).toLayer(
    Effect.gen(function* () {
      const store = yield* ontology.Store;
      const sources = projection.sources();
      return Effect.fn(function* (
        batch: ReadonlyArray<{
          readonly key: unknown;
          readonly event: { readonly _tag: string };
          readonly state: unknown;
        }>,
      ) {
        for (const { key, event, state } of batch) {
          // An aggregate key is a ref; a schema key is the value itself.
          const subject =
            typeof key === "object" && key !== null ? (key as { readonly id: unknown }).id : key;
          for (const { property, source } of sources) {
            if (source._tag === "AssertedBy" && source.event.tag !== event._tag) continue;
            const value =
              source._tag === "AssertedBy"
                ? source.value(event as never)
                : state === null || state === undefined
                  ? undefined
                  : source.value(state as never);
            // The store is this projection's own: a write it refuses is a defect, and is retried.
            yield* (
              value === undefined
                ? store.retract(property, subject)
                : store.assert(property, subject, value)
            ).pipe(Effect.orDie);
          }
        }
      }) as never;
    }),
  ) as import("effect/Layer").Layer<DomainProjection.Identifier<P>, never, StoreKey<Name>>;
