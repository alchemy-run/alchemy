// A hand-written file of Convex functions: what a file in `convex/` holds.
// Each function is an export of its own.
import { internalMutationGeneric, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { servedModule } from "./served.ts";

export const add = mutationGeneric({
  args: { topic: v.string(), text: v.string() },
  handler: (ctx, args) => ctx.db.insert("notes", args),
});

export const list = queryGeneric({
  args: { topic: v.string() },
  handler: async (ctx, { topic }) => {
    const notes = await ctx.db
      .query("notes")
      .withIndex("by_topic", (q) => q.eq("topic", topic))
      .collect();
    return notes.map((note) => String(note.text));
  },
});

export const stamp = internalMutationGeneric({
  args: { topic: v.string() },
  handler: (ctx, { topic }) => ctx.db.insert("notes", { topic, text: "stamp" }),
});

// Writes a document that the schema refuses: `text` is a number.
export const addNumber = mutationGeneric({
  args: { topic: v.string() },
  handler: (ctx, { topic }) => ctx.db.insert("notes", { topic, text: 1 }),
});

// Not a function: the class does not serve it.
export const LIMIT = 100;

export const NotesModule = servedModule(import.meta.url, { add, list, stamp, addNumber });

// Some of the functions of the file, as another module.
export const PickedNotesModule = servedModule(import.meta.url, { list });
