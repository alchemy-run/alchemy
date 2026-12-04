import * as AI from "@alchemy.run/ai";
import { Estimate } from "./Estimate.tool.ts";

export class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}

export const EngineerLive = Engineer.toLayer({
  description: "Answer questions about a repository.",
})`
  Answer what you are asked about a repository. Clone it and look around with
  ${AI.Bash}, and read files with ${AI.Read} and ${AI.Grep}. When asked how
  long a change would take, count the files it touches and call ${Estimate}.
`;
