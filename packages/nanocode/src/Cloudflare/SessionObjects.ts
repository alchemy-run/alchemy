import * as Objects from "nanocode-ts/cloudflare/objects";

export const { AgentSession } = Objects.create<{ RUNNER: Objects.Runner }>({
  hands: "attached",
  runner: (env) => env.RUNNER,
});

export default {
  fetch: () => new Response(null, { status: 404 }),
};
