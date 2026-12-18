import * as GitHub from "@alchemy.run/github";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Answered } from "./Answered.state.ts";
import { MARKER, PostAnswer, TooManyAnswers } from "./PostAnswer.tool.ts";
import { Repo } from "./Repo.ts";

/**
 * How `post_answer` posts a comment. It binds GitHub, so it is apart from the tool's declaration: the
 * web app imports the declaration (through the board's model), never this.
 */
export const PostAnswerLive = PostAnswer.make(
  Effect.gen(function* () {
    const comment = yield* GitHub.CreateIssueComment(yield* Repo);

    return Effect.fn(function* ({ issue, markdown }) {
      const { count } = yield* Answered;
      if (count >= 3) return yield* new TooManyAnswers({ count });
      const posted = yield* comment({
        issue_number: Number(issue),
        body: `${markdown}\n\n${MARKER}`,
      }).pipe(Effect.orDie);
      yield* Answered.update((answered) => ({ count: answered.count + 1 }));
      return { url: posted.html_url };
    });
  }),
).pipe(Layer.provide(GitHub.CreateIssueCommentHttp));
