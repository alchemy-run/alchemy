// One file with the infrastructure and the runtime code, as a Cloudflare
// Worker with `main: import.meta.url` is written. The bundler must take the
// declarations and the Layer, and leave the infrastructure out.
import * as Convex from "@alchemy.run/convex";
import * as Docker from "@alchemy.run/docker";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MessagesLive } from "../../effect/src/messages.live.ts";

export * from "../../effect/src/messages.ts";

export const Backend = Docker.Container("Backend", {
  name: "convex-backend",
  image: "ghcr.io/get-convex/convex-backend:latest",
  ports: [{ external: 3210, internal: 3210 }],
  start: true,
});

export const Functions = Effect.gen(function* () {
  const container = yield* Backend;
  return yield* Convex.Functions("Functions", {
    backend: {
      url: Output.map(container.id, () => "http://127.0.0.1:3210"),
      adminKey: Redacted.make("not-a-key"),
    },
    main: import.meta.url,
  });
});

export default MessagesLive;
