import answer from "virtual:answer";

// The dynamic import splits the bundle into a second chunk.
export default {
  fetch: async () => {
    const { suffix } = await import("./split-chunk.mjs");
    return new Response(`${answer}${suffix}`);
  },
};
