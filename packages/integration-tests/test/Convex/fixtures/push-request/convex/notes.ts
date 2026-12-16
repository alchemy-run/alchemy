import { componentsGeneric, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { shout } from "./shared/text";

const components = componentsGeneric();

// Answers through the component `counter`, and through the component that it uses.
export const measured = mutationGeneric({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    await ctx.runMutation(components.counter.counts.measure, { name });
    return await ctx.runQuery(components.counter.counts.read, { name });
  },
});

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
