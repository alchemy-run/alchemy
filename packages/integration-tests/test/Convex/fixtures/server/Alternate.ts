import * as Layer from "effect/Layer";
import AlternateArchiveLive from "./AlternateArchive.ts";
import { handlers, Press } from "./Backend.ts";

export { Press };
export default Press.make(
  { main: import.meta.url },
  Layer.mergeAll(handlers, AlternateArchiveLive),
);
