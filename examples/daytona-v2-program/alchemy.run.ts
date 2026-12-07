// alchemy.run.ts
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Runner from "./src/Runner.ts";

export default Alchemy.Stack(
  "DaytonaV2Program",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const runner = yield* Runner;
    return { url: runner.url.as<string>() };
  }),
);
