/** Every Recorder and Forgetful session a Durable Object of its own. */
import * as AICluster from "@alchemy.run/ai/EffectCluster";
import { ProcessesLive } from "../effect-cluster/processes.ts";
import { PiObjects } from "./cluster.ts";

export default AICluster.ProcessSessions(
  "PiObjectSessions",
  { main: import.meta.url, pool: PiObjects },
  ProcessesLive,
);
