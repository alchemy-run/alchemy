/** Every Recorder and Forgetful session an entity id of its own, on the pool's runners. */
import * as AICluster from "@alchemy.run/ai/EffectCluster";
import { PiPool } from "./cluster.ts";
import { ProcessesLive } from "./processes.ts";

export default AICluster.ProcessSessions(
  "PiSessions",
  { main: import.meta.url, pool: PiPool },
  ProcessesLive,
);
