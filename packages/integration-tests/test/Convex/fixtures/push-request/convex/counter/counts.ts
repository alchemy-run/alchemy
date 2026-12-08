import { mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";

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
