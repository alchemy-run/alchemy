// Functions in one object, as the default export: the form of a file that a
// library on top of Convex generates for a group of functions.
import { mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";

export default {
  add: mutationGeneric({
    args: { topic: v.string(), text: v.string() },
    handler: (ctx, args) => ctx.db.insert("notes", args),
  }),
  count: queryGeneric({
    args: { topic: v.string() },
    handler: async (ctx, { topic }) =>
      (
        await ctx.db
          .query("notes")
          .withIndex("by_topic", (q) => q.eq("topic", topic))
          .collect()
      ).length,
  }),
  // A reserved word as the name of a function.
  delete: mutationGeneric({
    args: { topic: v.string() },
    handler: async (ctx, { topic }) => {
      const notes = await ctx.db
        .query("notes")
        .withIndex("by_topic", (q) => q.eq("topic", topic))
        .collect();
      for (const note of notes) await ctx.db.delete(note._id);
      return notes.length;
    },
  }),
  // Not named by the stack, so it is not a function of the deployment.
  hidden: queryGeneric({ args: {}, handler: () => "hidden" }),
};
