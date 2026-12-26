import { loose, probe, Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Api from "../src/Api.ts";
import type * as Model from "../src/Model.ts";
import {
  AskOrder,
  FinishOrder,
  HurryOrder,
  Live,
  OpenDepot,
  Rush,
  RushApi,
} from "./fixtures/Rush.model.ts";

// A reaction runs some time after the event it reacts to, and the commands it sends land
// some time apart. A caller's command can land anywhere between. A rule is said to hold
// wherever nothing is left to react, and that has to be so whatever landed on the way.

const rules = (model: Model.Any, api: Api.Any, file: string, depth: number) =>
  Verify.replayed(model, {
    source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
    apis: [api],
    depth,
    walks: { count: 0 },
  }).pipe(
    Effect.map((report) => Object.fromEntries(report.rules.map((rule) => [rule.name, rule]))),
    Effect.provide(NodeServices.layer),
  );

/** The events each instance has recorded, by `Aggregate/id`, on the real model in memory. */
const eventsOf = Effect.fn(function* (
  probed: Parameters<Parameters<typeof probe>[0]>[0],
  aggregate: string,
  id: string,
) {
  const store = probed.internals.aggregates.get(aggregate)!;
  const events = store.events ? yield* store.events(id) : [];
  return events.map((each) => (each.event as { readonly _tag: string })._tag);
});

it.effect(
  "on the real model a caller's command lands between two commands one policy sends",
  () =>
    Effect.gen(function* () {
      const seen: Array<ReadonlyArray<string>> = [];
      const story = Story.make(Rush, { layer: Live, apart: true });
      yield* story(
        loose,
        Story.when(new OpenDepot({ id: "d", amount: 5 })),
        probe((probed) =>
          Effect.gen(function* () {
            const send = (command: { readonly _tag: string }, id: string) =>
              probed.internals.commands
                .get(command._tag)!
                .send(command as never, { commandId: id })
                .pipe(Effect.ignore);
            yield* send(new AskOrder({ id: "o", from: "d", amount: 5 }), "ask");
            // The policy starts and sends its first command, which waits its turn; then that lands.
            yield* probed.control.step;
            yield* probed.control.step;
            seen.push(yield* eventsOf(probed, "Depot", "d"));
            seen.push(yield* eventsOf(probed, "Order", "o"));
            // The order is still asked: a caller finishes it before the policy does.
            yield* send(new FinishOrder({ id: "o" }), "finish");
            yield* probed.control.drain;
            seen.push(yield* eventsOf(probed, "Order", "o"));
          }).pipe(Effect.mapError(String)),
        ),
      ).pipe(Effect.ignore);
      expect(seen).toEqual([
        ["DepotOpened", "DepotDrawn"],
        ["OrderAsked"],
        // The caller's, and nothing after it: the policy's own was refused.
        ["OrderAsked", "OrderFinished"],
      ]);
    }),
  60_000,
);

it.effect(
  "a rule that holds only if nothing lands between a command and its reaction is broken, not proved",
  () =>
    Effect.gen(function* () {
      // What the done orders asked for is no more than was drawn: so it is where the policy
      // finishes each order after drawing for it. A caller who finishes one first breaks it.
      const rush = yield* rules(Rush, RushApi, "Rush", 2);
      expect(rush["Rush.OrderDoneWasDrawn"]).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "a search sends a command before what reacts to the last one has run",
  () =>
    Effect.gen(function* () {
      // An order is hurried only while it is asked, and the policy finishes it at once:
      // one is done in a hurry only if the hurry lands between the two.
      const shallow = yield* rules(Rush, RushApi, "Rush", 1);
      expect(shallow["Rush.NoOrderDoneInAHurry"]).toMatchObject({ standing: "checked" });
      const rush = yield* rules(Rush, RushApi, "Rush", 3);
      expect(rush["Rush.NoOrderDoneInAHurry"]).toMatchObject({ standing: "broken" });
    }),
  300_000,
);

it.effect(
  "the same run on the real model: an order hurried before the policy finishes it is done in a hurry",
  () =>
    Effect.gen(function* () {
      const states: Array<unknown> = [];
      const story = Story.make(Rush, { layer: Live, apart: true });
      yield* story(
        loose,
        Story.when(new OpenDepot({ id: "d", amount: 5 })),
        probe((probed) =>
          Effect.gen(function* () {
            const send = (command: { readonly _tag: string }, id: string) =>
              probed.internals.commands
                .get(command._tag)!
                .send(command as never, { commandId: id })
                .pipe(Effect.ignore);
            yield* send(new AskOrder({ id: "o", from: "d", amount: 5 }), "ask");
            yield* send(new HurryOrder({ id: "o" }), "hurry");
            yield* probed.control.drain;
            states.push((yield* probed.internals.aggregates.get("Order")!.state("o")).state);
          }).pipe(Effect.mapError(String)),
        ),
      ).pipe(Effect.ignore);
      expect(states).toEqual([{ _tag: "Done", amount: 5, hurried: true }]);
    }),
  60_000,
);
