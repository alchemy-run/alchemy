// Compile-only checks for the registration boundary and typed clients.
import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import ArchiveLive, { Archive, Copy, CopyLive } from "./archive.ts";
import { Press, handlers } from "./Backend.ts";
import { Publish } from "./publish.ts";
import { ReadLive } from "./read.ts";

export const typeChecks = () => {
  const source = { main: import.meta.url };
  // @ts-expect-error a single handler cannot implement the whole server
  Press.make(source, Layer.mergeAll(ReadLive, ArchiveLive));
  // @ts-expect-error the archive needs its nested component
  Archive.make(source, CopyLive);
  // @ts-expect-error Press needs its archive implementation
  Press.make(source, handlers);
  const closed: Layer.Layer<typeof Press.registration.Identifier> = Press.make(
    source,
    Layer.mergeAll(handlers, ArchiveLive),
  );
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
