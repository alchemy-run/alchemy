import * as AI from "@alchemy.run/ai";
import * as AIE2B from "@alchemy.run/ai/E2B";
import * as E2B from "@alchemy.run/e2b";
import * as Layer from "effect/Layer";

/** One E2B sandbox per session, started from an image that has git. */
export const Sandbox = AIE2B.Sandboxes(
  E2B.Template("Base", {
    image: "node:22-bookworm",
    run: [
      "git config --system user.name agent",
      "git config --system user.email agent@example.com",
    ],
  }),
).pipe(Layer.provide(AI.EphemeralWorkspaces));
