import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { Default } from "./pool.ts";
import { Sessions } from "./resources.ts";

/** Receives the Traced Worker's events, and writes what it saw to KV. */
export const TailSink = Workerd.Worker("TailSink", {
  main: `${import.meta.dirname}/tail-sink.ts`,
  name: "tail-sink",
  env: { LOG: Sessions },
}).pipe(Effect.provide(Default));

/** Answers the Traced Worker's outbound requests. */
export const Egress = Workerd.Worker("Egress", {
  main: `${import.meta.dirname}/egress.ts`,
  name: "egress",
}).pipe(Effect.provide(Default));

export const Traced = Workerd.Worker("Traced", {
  main: `${import.meta.dirname}/traced.ts`,
  tailConsumers: ["tail-sink"],
  outbound: "egress",
}).pipe(Effect.provide(Default));

/** Receives the Api's Analytics Engine data points, and records that one came. */
export const EventSink = Workerd.Worker("EventSink", {
  main: `${import.meta.dirname}/event-sink.ts`,
  name: "event-sink",
  env: { LOG: Sessions },
}).pipe(Effect.provide(Default));
