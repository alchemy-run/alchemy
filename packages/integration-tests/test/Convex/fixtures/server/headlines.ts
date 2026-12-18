import * as Convex from "@alchemy.run/convex";
import * as Schema from "effect/Schema";

export const Headline = Schema.Struct({ headline: Schema.String });
export const Headlines = Convex.Table("headlines", Headline);
