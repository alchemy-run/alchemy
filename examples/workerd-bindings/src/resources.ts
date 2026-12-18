import * as Workerd from "@alchemy.run/workerd";

export const Sessions = Workerd.KV.Namespace("Sessions");
export const Uploads = Workerd.R2.Bucket("Uploads");
export const App = Workerd.D1.Database("App");
export const Jobs = Workerd.Queues.Queue("Jobs");
