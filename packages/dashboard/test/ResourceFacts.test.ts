import { expect, it } from "vitest";
import { cronInWords } from "../src/internal/Stack/StackDiagram.ts";

it("writes simple crons in words and keeps every other cron as it is", () => {
  expect(
    [
      "0 3 * * *",
      "5 * * * *",
      "*/15 * * * *",
      "17 */6 * * *",
      "2,7,22 * * * *",
      "0 3 * * 1",
      "@daily",
    ].map(cronInWords),
  ).toEqual([
    "Daily at 03:00 UTC",
    "Hourly at :05",
    "Every 15 minutes",
    "Every 6 hours at :17",
    "3 times an hour",
    "0 3 * * 1",
    "@daily",
  ]);
});
