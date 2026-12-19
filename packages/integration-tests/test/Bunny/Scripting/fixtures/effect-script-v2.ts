// The next version of `effect-script.ts`: the same script, with new code, a
// changed variable and a changed secret.
import * as Bunny from "@alchemy.run/bunny";
import * as Redacted from "effect/Redacted";
import { program } from "./effect-program.ts";

export default class EffectApi extends Bunny.Scripting.EdgeScript<EffectApi>()(
  "EffectApi",
  {
    main: import.meta.url,
    env: { GREETING: "bonjour", API_KEY: Redacted.make("secret-two") },
  },
  program("v2"),
) {}
