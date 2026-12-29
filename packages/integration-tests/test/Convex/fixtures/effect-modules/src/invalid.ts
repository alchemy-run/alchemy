// Functions used to exercise registration and build-time diagnostics.
import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { MessagesLive } from "./messages.live.ts";
import { AddMessage, ListMessages } from "./messages.ts";

const here = { main: import.meta.url };

// This implementation shares a Layer and a Convex path prefix with a different file.
export const anotherList = Convex.serve(ListMessages, here, MessagesLive);

// Only the array is exported. Its query must never resolve to anotherList.
const emptyList = Convex.serve(
  ListMessages,
  here,
  Layer.succeed(ListMessages, () => Effect.succeed([])),
);
export const selected = [emptyList] as const;

export class OtherAdd extends Convex.Mutation<OtherAdd>()("messages:add", {
  args: Schema.Struct({}),
}) {}
const otherLive = Layer.succeed(OtherAdd, () => Effect.void);
// @ts-expect-error a Layer for a different declaration with the same path
export const missing = Convex.serve(AddMessage, here, otherLive);

// The constructor reads a variable that no deploy of the tests has.
export const unset = Convex.serve(
  AddMessage,
  here,
  Layer.effect(
    AddMessage,
    Effect.gen(function* () {
      const prefix = yield* Config.String("ALCHEMY_TEST_UNSET_PREFIX");
      return () => Effect.die(prefix);
    }),
  ),
);

export class CountMessages extends Convex.Query<CountMessages>()("stats:count", {
  args: Schema.Struct({}),
  returns: Schema.Number,
}) {}

const CountLive = Layer.succeed(
  CountMessages,
  Effect.fn(function* () {
    return 0;
  }),
);
export const nodeQuery = Convex.serve(CountMessages, { ...here, runtime: "node" }, CountLive);

export class Touch extends Convex.Action<Touch>()("messages:touch", {
  args: Schema.Struct({}),
}) {}
export const nodeAction = Convex.serve(
  Touch,
  { ...here, runtime: "node" },
  Layer.succeed(
    Touch,
    Effect.fn(function* () {}),
  ),
);

export class Reserved extends Convex.Query<Reserved>()("crons:tick", { args: Schema.Struct({}) }) {}
export const reserved = Convex.serve(
  Reserved,
  here,
  Layer.succeed(
    Reserved,
    Effect.fn(function* () {}),
  ),
);
export class NestedSchema extends Convex.Query<NestedSchema>()("notes/schema:read", {
  args: Schema.Struct({}),
}) {}
export const nestedSchema = Convex.serve(
  NestedSchema,
  here,
  Layer.succeed(
    NestedSchema,
    Effect.fn(function* () {}),
  ),
);
export class BadPath extends Convex.Query<BadPath>()("messages:not-valid", {
  args: Schema.Struct({}),
}) {}
export const badPath = Convex.serve(
  BadPath,
  here,
  Layer.succeed(
    BadPath,
    Effect.fn(function* () {}),
  ),
);
