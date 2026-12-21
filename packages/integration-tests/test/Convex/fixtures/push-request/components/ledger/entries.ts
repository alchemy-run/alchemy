import { mutationGeneric } from "convex/server";
import { v } from "convex/values";

export const record = mutationGeneric({
  args: { note: v.string() },
  handler: async (_ctx, { note }) => note.length,
});
