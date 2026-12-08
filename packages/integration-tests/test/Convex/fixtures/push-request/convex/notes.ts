import { mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { shout } from "./shared/text";

export const titles = queryGeneric({
  args: {},
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").collect();
    return notes.map((note) => shout(String(note.title)));
  },
});

export const add = mutationGeneric({
  args: { title: v.string() },
  handler: (ctx, { title }) => ctx.db.insert("notes", { title, pinned: false }),
});

export const sweep = mutationGeneric({
  args: {},
  handler: async (ctx) => {
    for (const note of await ctx.db.query("notes").collect()) {
      if (note.pinned !== true) await ctx.db.delete(note._id);
    }
  },
});
