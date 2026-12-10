import * as Hetzner from "@alchemy.run/hetzner";
import { ServerHost } from "alchemy/Runtime/ServerHost";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

export const SourceChangeBox = Hetzner.Server("SourceChangeBox", {
  serverType: "cpx12",
  image: "ubuntu-24.04",
  location: "nbg1",
});

/**
 * An Effect-native Service whose only change between deploys is the source
 * of an imported module (`marker.ts`), so its props stay identical.
 */
export default class SourceChangeService extends Hetzner.Service<SourceChangeService>()(
  "SourceChangeService",
  {
    server: SourceChangeBox,
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const host = yield* ServerHost;

    yield* host.run(Effect.log(sourceChangeMarker).pipe(Effect.andThen(Effect.never)));
  }),
) {}
