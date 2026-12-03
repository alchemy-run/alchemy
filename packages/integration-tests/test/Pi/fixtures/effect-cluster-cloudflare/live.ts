import * as AICluster from "@alchemy.run/ai/EffectCluster";
/** Every Recorder and Forgetful session a Durable Object of its own. */
import * as PiCluster from "@alchemy.run/pi/EffectCluster";
import { processesLive } from "../processes.ts";
import { PiObjects } from "./cluster.ts";

export default AICluster.EntitySessions(
  "PiObjectSessions",
  { main: import.meta.url, pool: PiObjects },
  processesLive(PiCluster.EntityStorage),
);
