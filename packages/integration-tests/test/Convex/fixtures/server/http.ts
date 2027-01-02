import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import { Headline } from "./headlines.ts";
import { Read } from "./read.ts";
import { Submit } from "./submit.ts";

export class Latest extends Convex.HttpAction<Latest>()({
  method: "GET",
  path: "/headlines",
  success: Read.returns,
}) {}
export const LatestLive = Layer.succeed(Latest, () => Convex.run(Read));

export class Post extends Convex.HttpAction<Post>()({
  method: "POST",
  path: "/headlines",
  payload: Headline,
  success: Submit.returns,
}) {}
// The payload is valid, but the trimmed headline can be empty, which Submit refuses.
const PostLive = Layer.succeed(Post, ({ payload }) =>
  Convex.run(Submit, { headline: payload.headline.trim() }),
);

export const HttpLive = Layer.mergeAll(LatestLive, PostLive);
