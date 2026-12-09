/** The Railway suite's front: a public Railway Service in the cluster's project, calling everything through the gateways. */
import * as Railway from "@alchemy.run/railway";
import { frontApp } from "../app.ts";
import { Project } from "./cluster.ts";
import { Tally } from "./tally.ts";

export default class Front extends Railway.Service<Front>()(
  "ClusterRailwayFront",
  { project: Project, main: import.meta.url },
  frontApp(Tally),
) {}
