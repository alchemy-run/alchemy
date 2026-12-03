/**
 * Every Recorder and Forgetful session a Durable Object of its own. The
 * sessions read `PI_GENERATION`, so a deploy that changes it gives the
 * pool's Worker a new version, which an idle object moves to on its next
 * call: it starts again with nothing in memory.
 */
import * as AICluster from "@alchemy.run/ai/EffectCluster";
import * as Config from "effect/Config";
import * as Layer from "effect/Layer";
import { ProcessesLive } from "../effect-cluster/processes.ts";
import { PiObjects } from "./cluster.ts";

export default AICluster.ProcessSessions(
  "PiObjectSessions",
  { main: import.meta.url, pool: PiObjects },
  Layer.mergeAll(ProcessesLive, Layer.effectDiscard(Config.String("PI_GENERATION"))),
);
