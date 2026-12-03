/** Every Recorder and Forgetful session a Rivet Durable Object of its own. */
import * as AIRivet from "@alchemy.run/ai/Rivet";
import * as PiRivet from "@alchemy.run/pi/Rivet";
import { processesLive } from "../processes.ts";
import { PiRivetPool } from "./cluster.ts";

export default AIRivet.DurableObjectSessions(
  "PiRivetSessions",
  { main: import.meta.url, pool: PiRivetPool },
  processesLive(PiRivet.DurableObjectStorage),
);
