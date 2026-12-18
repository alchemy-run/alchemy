// The backend code of the app, in two versions. A stack lists one of them.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class Code extends Convex.Query<Code>()("site:code", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

const code = (text: string) =>
  Convex.serve(
    Code,
    { main: import.meta.url },
    Layer.succeed(Code, () => Effect.succeed(text)),
  );

export const codeOne = code("c1");
export const codeTwo = code("c2");
