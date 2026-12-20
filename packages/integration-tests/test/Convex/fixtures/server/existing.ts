import * as Convex from "@alchemy.run/convex/Server";
import { queryGeneric } from "convex/server";
import { v } from "convex/values";

// Existing Convex exports need no extra Layer in the server implementation.
export const greet = Convex.serve(
  "existing:greet",
  { main: import.meta.url },
  queryGeneric({
    args: { name: v.string() },
    handler: (_, { name }) => "Hello " + name,
  }),
);
