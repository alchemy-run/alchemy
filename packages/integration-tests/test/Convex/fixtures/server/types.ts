// Compile-only checks for the registration boundary and typed clients.
import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import { Archive, Copy } from "./archive.ts";
import { Press, handlers } from "./Backend.ts";
import { Publish } from "./publish.ts";
import { ReadLive } from "./read.ts";

export const typeChecks = () => {
  const register = Press.register({ main: import.meta.url });
  // @ts-expect-error a single handler cannot implement the whole server
  register(Press.make().pipe(Layer.provide(ReadLive)));
  // @ts-expect-error the archive's query still needs its implementation
  Archive.register(Archive.make());
  // @ts-expect-error the stack still needs the archive's registration
  const closed: Layer.Layer<typeof Press.registration.Identifier> = register(handlers);
  // @ts-expect-error a component can only call functions in its public API
  Archive.run(Publish, {});
  // @ts-expect-error the archive expects a string headline
  Archive.run(Copy, { headline: 123 });
  // @ts-expect-error a deployment root cannot be mounted as a child
  Convex.Server("Other", { functions: [], components: [Press] });
  // @ts-expect-error component public functions are callable only by their parent
  Convex.api<typeof Archive>();
  const api = Convex.api<typeof Press>();
  // @ts-expect-error a browser cannot access internal functions
  api.press.publish;
  // @ts-expect-error a component's functions do not belong to the app's API
  api.entries.copy;
  return closed;
};
