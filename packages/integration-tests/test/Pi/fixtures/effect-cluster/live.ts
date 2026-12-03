import * as AICluster from "@alchemy.run/ai/EffectCluster";
/** Every Recorder and Forgetful session an entity id of its own, on the pool's runners. */
import * as PiCluster from "@alchemy.run/pi/EffectCluster";
import { processesLive } from "../processes.ts";
import { PiPool } from "./cluster.ts";

export default AICluster.EntitySessions(
  "PiSessions",
  { main: import.meta.url, pool: PiPool },
  processesLive(PiCluster.EntityStorage),
);
