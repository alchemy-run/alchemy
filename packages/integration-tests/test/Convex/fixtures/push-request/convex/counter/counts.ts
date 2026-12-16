import { componentsGeneric, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";

const components = componentsGeneric();

export const read = queryGeneric({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const rows = await ctx.db.query("counts").collect();
    return rows.find((row) => row.name === name)?.value ?? 0;
  },
});

export const bump = mutationGeneric({
  args: { name: v.string() },
  handler: (ctx, { name }) => ctx.db.insert("counts", { name, value: 1 }),
});

// The value comes from the component that this component uses.
export const measure = mutationGeneric({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const value = await ctx.runMutation(components.ledger.entries.record, { note: name });
    await ctx.db.insert("counts", { name, value });
  },
});
