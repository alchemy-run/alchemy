/** All of Rivet in one Railway project: the control plane, a pool of nodes and the Services pool. */
import * as Railway from "@alchemy.run/railway";
import * as RivetRailway from "@alchemy.run/rivet/Railway";
import * as Layer from "effect/Layer";

export const Project = Railway.Project("RivetRailwayProject");

export const Cluster = RivetRailway.ServiceControlPlane("Rivet", { project: Project });
// Nodes run in the control plane's project and reach it over the private network.
export const Default = RivetRailway.ServicePool("Default").pipe(Layer.provide(Cluster));
// Rivet Services: Durable Streams.
export const Services = RivetRailway.ServicesPool("Services").pipe(Layer.provide(Cluster));
