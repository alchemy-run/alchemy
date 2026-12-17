import { queryGeneric } from "convex/server";

// A plain Convex function, which an Effect function calls by reference.
export const hello = queryGeneric({ args: {}, handler: async () => "plain" });
