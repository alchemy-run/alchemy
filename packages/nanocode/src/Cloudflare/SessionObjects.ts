import type { App } from "nanocode-ts/cloudflare";
import * as Objects from "nanocode-ts/cloudflare/objects";
import { active } from "../internal/authority.ts";

export const { AgentSession } = Objects.create<{
  RUNNER: Objects.Runner;
  AUTH?: App.PrivateBinding;
}>({
  active,
  activeCacheMs: 0,
  hands: "attached",
  runner: (env) => env.RUNNER,
});

export default {
  fetch: () => new Response(null, { status: 404 }),
};
