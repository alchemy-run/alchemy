// The Convex host of the catalog: one Convex function for each command, a
// query for a read-only command and a mutation for the others, with
// validators made from the command's codecs. `Db` is over `ctx.db`.
import { validator } from "@alchemy.run/convex/Server";
import type { GenericDatabaseReader, GenericDatabaseWriter, GenericDataModel } from "convex/server";
import { defineSchema, defineTable, mutationGeneric, queryGeneric } from "convex/server";
import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import { type CommandName, commands, Db, type DbShape, Note, tables } from "./catalog.ts";

const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(Note));

const readDb = (db: GenericDatabaseReader<GenericDataModel>): DbShape => ({
  insert: () => Effect.die(new Error("A read-only command wrote")),
  byChannel: (channel) =>
    Effect.promise(() =>
      db
        .query("notes")
        .withIndex("by_channel", (range) => range.eq("channel", channel))
        .collect(),
    ).pipe(
      Effect.map((rows) => rows.map(({ _id, _creationTime, ...fields }) => fields)),
      Effect.flatMap(decodeNotes),
      Effect.orDie,
    ),
});

const writeDb = (db: GenericDatabaseWriter<GenericDataModel>): DbShape => ({
  ...readDb(db),
  insert: (table, note) => Effect.promise(() => db.insert(table, note)),
});

/** A query or mutation fails at any timer, so a fiber yields with microtasks only. */
const run = (effect: Effect.Effect<unknown>) =>
  Effect.runPromise(effect, { scheduler: new Scheduler.MixedScheduler("sync") });

const validators = (name: CommandName) => ({
  args: { args: validator(commands[name].args) },
  returns: validator(commands[name].result),
});

export const commandQuery = (name: CommandName) =>
  queryGeneric({
    ...validators(name),
    handler: (ctx, input) =>
      run(commands[name].run(input.args).pipe(Effect.provideService(Db, readDb(ctx.db)))),
  });

export const commandMutation = (name: CommandName) =>
  mutationGeneric({
    ...validators(name),
    handler: (ctx, input) =>
      run(commands[name].run(input.args).pipe(Effect.provideService(Db, writeDb(ctx.db)))),
  });

/** The Convex schema, from the tables of the catalog. */
export const schema = defineSchema({
  notes: defineTable(validator(tables.notes.schema)).index("by_channel", [
    ...tables.notes.indexes.by_channel,
  ]),
});
