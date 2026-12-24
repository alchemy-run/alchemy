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
  GitHub.GetIssueHttp,
  GitHub.ListIssueCommentsHttp,
  // The coding tools work in the issue's sandbox.
).pipe(Layer.provideMerge(Sandbox));

const instructions = [
  "You answer issues on a GitHub repository, cloned in /home/user/repo.",
  "Read the files that matter with your tools before you answer.",
  "Your answer is posted on the issue as a comment, so write it in Markdown and keep it short.",
].join("\n");

interface Job {
  issue: number;
  text: string;
  deliveryId: string;
}

/** One Durable Object per issue: Nanocode and its session, the sandbox its tools work in, and its answers. */
export default class Issue extends Cloudflare.DurableObject<Issue>()(
  "Issue",
  Effect.gen(function* () {
    const harness = yield* Nanocode.Harness({
      models: [Fast],
      tools: [AI.CodingTools, SearchIssues],
    });
    const repo = yield* Repo;
    const getIssue = yield* GitHub.GetIssue(repo);
    const createComment = yield* GitHub.CreateIssueComment(repo);
    const listComments = yield* GitHub.ListIssueComments(repo);

    const isOpen = (issue: number) =>
      Effect.map(getIssue({ issue_number: issue }), ({ state }) => state === "open");

    return Effect.gen(function* () {
      const session = harness.session("issue");

      // A prompt runs for minutes, so it runs from the object's alarm and not
      // inside the webhook's request.
      const answer = yield* Alchemy.makeCallback(
        "answer",
        Effect.fn(function* (job: Job) {
          // Closing the issue deleted its session, and this job must not make a new one.
          if (!(yield* isOpen(job.issue))) return;
          // A failed turn stays failed under its ID, so say so instead of running the job again.
          const text = yield* Effect.gen(function* () {
            if (!(yield* session.exists)) yield* harness.session("issue", { instructions }).open();
            return (yield* session.prompt(job.text, { requestId: job.deliveryId })).text;
          }).pipe(
            Effect.tapError(Effect.logError),
            Effect.catchTag("HarnessError", () =>
              Effect.succeed("I could not answer this. Comment again to have me retry."),
            ),
          );
          // The alarm runs a job again if the object dies before it finishes, and
          // the answer may be on the issue by then.
          const delivery = `<!-- ${job.deliveryId} -->`;
          for (let page = 1; ; page++) {
            const comments = yield* listComments({ issue_number: job.issue, per_page: 100, page });
            if (comments.some((comment) => comment.body?.includes(delivery))) return;
            if (comments.length < 100) break;
          }
          // Closing the issue meanwhile ended the turn: there is nobody to answer.
          if (!(yield* isOpen(job.issue))) return;
          yield* createComment({
            issue_number: job.issue,
            body: `${text}\n\n${MARKER}\n${delivery}`,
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
