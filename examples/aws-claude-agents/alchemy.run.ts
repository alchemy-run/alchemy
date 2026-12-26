import * as AWS from "@alchemy.run/aws";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

const aws = AWS.providers();

export default Alchemy.Stack(
  "ClaudeAgents",
  { providers: aws, state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return {
      // curl "<ask>" asks one session of the Engineer and waits for its answer.
      ask: Output.interpolate`${api.functionUrl}ask?session=demo&text=Clone+https://github.com/effect-ts/effect-smol+and+count+its+packages`,
      history: Output.interpolate`${api.functionUrl}history?session=demo`,
    };
  }),
);
