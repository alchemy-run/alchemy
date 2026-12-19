// The server runs in a bunny.net Edge Script, so environment values
// declared in alchemy.run.ts are script variables, read from `process.env`.
export const load = () => {
  return {
    greeting: process.env.GREETING ?? "Hello!",
  };
};
