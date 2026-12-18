import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Nanocode from "@alchemy.run/nanocode";
import * as NanocodeCloudflare from "@alchemy.run/nanocode/Cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Fast, FastLive } from "./models.ts";
import { MARKER, Repo } from "./Repo.ts";
import { Sandbox } from "./Sandbox.ts";
import { SearchIssues, SearchIssuesLive } from "./SearchIssues.tool.ts";

const HarnessLive = Layer.mergeAll(
  FastLive,
  SearchIssuesLive,
  Nanocode.CodingTools,
  Nanocode.HarnessLive.pipe(Layer.provide(NanocodeCloudflare.DurableObjectStorage())),
  GitHub.CreateIssueCommentHttp,
  // The coding tools work in the issue's sandbox.
).pipe(Layer.provideMerge(Sandbox));

const instructions = [
  "You answer issues on a GitHub repository, cloned in /home/user/repo.",
  "Read the files that matter with your tools before you answer.",
  "Your answer is posted on the issue as a comment, so write it in Markdown and keep it short.",
].join("\n");

/** One Durable Object per issue: Nanocode and its session, the sandbox its tools work in, and its answers. */
export default class Issue extends Cloudflare.DurableObject<Issue>()(
  "Issue",
  Effect.gen(function* () {
    const harness = yield* Nanocode.Harness({
      models: [Fast],
      tools: [AI.CodingTools, SearchIssues],
    });
    const createComment = yield* GitHub.CreateIssueComment(yield* Repo);

    return Effect.gen(function* () {
      const session = harness.session("issue");

      // A prompt runs for minutes, so it runs from the object's alarm and not
      // inside the webhook's request.
      const answer = yield* Alchemy.makeCallback(
        "answer",
        Effect.fn(function* (job: { issue: number; text: string; deliveryId: string }) {
          if (!(yield* session.exists)) yield* harness.session("issue", { instructions }).open();
          const reply = yield* session.prompt(job.text, { requestId: job.deliveryId });
          yield* createComment({
            issue_number: job.issue,
            body: `${reply.text}\n\n${MARKER}`,
          });
        }, Effect.orDie),
      );

      return {
        /** Answer an issue or a reply on it. Returns once the job is stored. */
        ask: Effect.fn(function* (issue: number, text: string, deliveryId: string) {
          yield* answer.schedule(deliveryId, {
            after: 0,
            payload: { issue, text, deliveryId },
          });
        }),
        /** Names of the tools called on the latest page. */
        toolCalls: Effect.fn(function* () {
          if (!(yield* session.exists)) return [];
          const page = yield* session.history({ order: "desc" });
          return page.items.flatMap(({ item }) =>
            item.type === "assistant" ? item.toolCalls.map((call) => call.name) : [],
          );
        }, Effect.orDie),
        closed: () => session.delete.pipe(Effect.orDie),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }).pipe(Effect.provide(HarnessLive)),
) {}
