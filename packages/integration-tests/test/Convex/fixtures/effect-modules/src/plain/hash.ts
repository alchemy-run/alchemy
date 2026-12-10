"use node";

// A hand-written file of Convex functions for Node.js.
import { createHash } from "node:crypto";
import { actionGeneric, makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { servedModule } from "./served.ts";

const list = makeFunctionReference<"query", { topic: string }, Array<string>>("notes:list");

export const sha256 = actionGeneric({
  args: { topic: v.string() },
  handler: async (ctx, { topic }) => {
    const texts = await ctx.runQuery(list, { topic });
    return createHash("sha256").update(texts.join("\n")).digest("hex");
  },
});

export const HashModule = servedModule(import.meta.url, { sha256 }, "node");
