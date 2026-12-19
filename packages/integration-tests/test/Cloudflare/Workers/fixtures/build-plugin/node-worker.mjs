import { Buffer } from "node:buffer";
import answer from "virtual:answer";

// A Node import (needs the bundling default `nodejs_compat` on an old date)
// plus a dynamic import, split into a chunk under nested output names.
export default {
  fetch: async () => {
    const { suffix } = await import("./split-chunk.mjs");
    return new Response(Buffer.from(`${answer}${suffix}`).toString());
  },
};
