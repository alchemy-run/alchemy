import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Core from "@alchemy.run/test/Core";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/**
 * Plan a stack that only reads `lookup`, and return the attributes it
 * resolved. The probe is a network that is never deployed: a plan reads, so
 * nothing is written and no state row exists for the looked-up file.
 */
const decodeLabel = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const planLookup = Effect.fn(function* (lookup: Output.Output<unknown> | object) {
  const probe = Core.scratchStack({ providers: Quadlet.providers() }, "QuadletLookupProbe");
  const plan = yield* probe.plan(
    Quadlet.Network("lookup-probe", {
      scope: "user",
      network: {
        Label: Output.map(lookup as Output.Output<unknown>, (attrs) => JSON.stringify(attrs)),
      },
    }),
  );
  const node = plan.resources["lookup-probe"] as { props: { network: { Label: string } } };
  return yield* decodeLabel(node.props.network.Label);
});

/** Check a lookup resolves the attributes the deploy returned. */
export const expectFound = Effect.fn(function* (
  lookup: Output.Output<unknown> | object,
  expected: object,
) {
  const found = yield* planLookup(lookup).pipe(
    Effect.catchDefect((defect) =>
      Predicate.isTagged(defect, "LookupNotFoundError") ? Effect.fail(defect) : Effect.die(defect),
    ),
    Effect.retry({ times: 4, schedule: Schedule.spaced("1 second") }),
  );
  const want = yield* decodeLabel(JSON.stringify(expected));
  const mismatches = Object.fromEntries(
    Object.entries(want)
      .filter(([key, value]) => JSON.stringify(found[key]) !== JSON.stringify(value))
      .map(([key, value]) => [key, { lookup: found[key], deploy: value }]),
  );
  expect(mismatches).toEqual({});
});
