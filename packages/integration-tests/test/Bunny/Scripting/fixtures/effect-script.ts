// An Effect Edge Script: this file is both the declaration the stack deploys
// and the program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
import * as Redacted from "effect/Redacted";
import { program } from "./effect-program.ts";

export default class EffectApi extends Bunny.Scripting.EdgeScript<EffectApi>()(
  "EffectApi",
  {
    main: import.meta.url,
    env: { GREETING: "hello", API_KEY: Redacted.make("secret-one") },
  },
  program("v1"),
) {}
