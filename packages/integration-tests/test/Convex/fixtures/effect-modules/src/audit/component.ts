// A component that the app defines. It has the props of the app: the tables,
// the files of functions and the jobs. The name is the one that the app
// mounts it under.
import * as Convex from "@alchemy.run/convex/Server";
import * as Duration from "effect/Duration";
import { LogModule } from "./log.live.ts";
import { Entries, Mark } from "./log.ts";

export const Audit = Convex.Component()("audit", {
  schema: [Entries],
  modules: { log: LogModule },
});

/** The same component under another name, with a job of its own. */
export const AuditWithJob = Convex.Component()("auditWithJob", {
  schema: [Entries],
  modules: { log: LogModule },
  crons: { mark: Convex.cronJob(Duration.seconds(1), Mark, { detail: "job" }) },
});
