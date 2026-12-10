import { cronJobs, makeFunctionReference } from "convex/server";

const crons = cronJobs();

crons.interval("sweep notes", { minutes: 30 }, makeFunctionReference<"mutation">("notes:sweep"));

export default crons;
