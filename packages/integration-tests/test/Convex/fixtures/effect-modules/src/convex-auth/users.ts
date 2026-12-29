// The users table as Convex defines it, and the users' notes as an Effect table.
import * as Convex from "@alchemy.run/convex/Server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const Notes = Convex.Table(
  "notes",
  Schema.Struct({ owner: Convex.Id("users"), body: Schema.String }),
  (table) => table.index("by_owner", ["owner"]),
);

export const authSchema = defineSchema({
  users: defineTable({ method: v.string() }),
  notes: Notes.definition,
});

/** Convex Auth calls this when somebody signs up. */
export class CreateUser extends Convex.Mutation<CreateUser>()("users:create", {
  args: Schema.Struct({
    method: Schema.Struct({ name: Schema.String, profile: Schema.Struct({}) }),
  }),
  returns: Convex.Id("users"),
  internal: true,
}) {}

export const createUser = Convex.serve(
  CreateUser,
  { main: import.meta.url },
  Layer.succeed(
    CreateUser,
    Effect.fn(function* ({ method }) {
      const { insert } = yield* Convex.Writer;
      return yield* Effect.promise(() => insert("users", { method: method.name }));
    }),
  ),
);
