// alchemy.run.ts
import * as Daytona from "@alchemy.run/daytona";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Runner from "./src/Runner.ts";

export default Alchemy.Stack(
  "DaytonaProgram",
  { providers: Daytona.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const runner = yield* Runner;
    return { url: runner.url.as<string>() };
  }),
);
