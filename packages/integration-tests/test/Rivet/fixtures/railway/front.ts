/** The HTTP front of the Railway conformance suite: a Railway Service in the control plane's project, calling the counter and a stream. */
import * as Railway from "@alchemy.run/railway";
import * as StreamFormat from "@alchemy.run/rivet/StreamFormat";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { durableStreamFront } from "../durable-stream-front.ts";
import { Project, Services } from "./cluster.ts";

export default class Front extends Railway.Service<Front>()(
  "RivetRailwayFront",
  { project: Project, main: import.meta.url },
  durableStreamFront.pipe(Effect.provide(Layer.mergeAll(Services, StreamFormat.Json))),
) {}
