import { cronJobs, makeFunctionReference } from "convex/server";

const crons = cronJobs();

crons.interval("measure", { minutes: 30 }, makeFunctionReference<"mutation">("notes:measured"), {
  name: "cron",
});

export default crons;
