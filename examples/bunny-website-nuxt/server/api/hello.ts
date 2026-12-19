// An ordinary nitro API route. The nitro server runs in a bunny.net Edge
// Script, so environment values from alchemy.run.ts are read from
// `process.env`.
export default defineEventHandler(() => {
  return {
    greeting: typeof process.env.GREETING === "string" ? process.env.GREETING : null,
  };
});
