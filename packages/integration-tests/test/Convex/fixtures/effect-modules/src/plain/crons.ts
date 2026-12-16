// A hand-written `crons.ts`: Convex's own list of jobs, with every kind of
// schedule that Convex has.
import { cronJobs, makeFunctionReference } from "convex/server";

const stamp = makeFunctionReference<"mutation", { topic: string }>("notes:stamp");

const crons = cronJobs();

crons.interval("each second", { seconds: 1 }, stamp, { topic: "second" });
crons.hourly("each hour", { minuteUTC: 5 }, stamp, { topic: "hour" });
crons.daily("each day", { hourUTC: 3, minuteUTC: 5 }, stamp, { topic: "day" });
crons.weekly("each week", { dayOfWeek: "monday", hourUTC: 3, minuteUTC: 5 }, stamp, {
  topic: "week",
});
crons.monthly("each month", { day: 1, hourUTC: 3, minuteUTC: 5 }, stamp, { topic: "month" });
crons.cron("by expression", "0 9 * * 1", stamp, { topic: "expression" });

export default crons;
