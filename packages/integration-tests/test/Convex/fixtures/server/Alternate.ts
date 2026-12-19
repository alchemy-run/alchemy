import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Archive, Copy, VaultLive } from "./archive.ts";
import { handlers, Press } from "./Backend.ts";

export { Press };

const Alternate = Archive.make().pipe(
  Layer.provide(Layer.succeed(Copy, ({ headline }) => Effect.succeed(`Alternate: ${headline}`))),
  Archive.register,
);

export default handlers.pipe(
  Press.register({ main: import.meta.url }),
  Layer.provide(Alternate),
  Layer.provide(VaultLive),
);
