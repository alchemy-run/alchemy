import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import { Triage } from "../Triage.process.ts";
import { IssueWork } from "./IssueWork.policy.ts";
import { Maintainer } from "./Maintainer.ts";
import { replied, started } from "./Said.ts";

/**
 * What the policy does. It holds Triage, so it is apart from the policy's
 * declaration: the web app imports the declaration (through the board's
 * model), never the process or its tools.
 */
export const IssueWorkLive = IssueWork.toLayer(
  Effect.gen(function* () {
    const triage = yield* Triage;
    // Nobody asked for this work: its sessions act as the board's bot.
    const bot = Maintainer.context("triage-bot");
    return ({ source, event }) =>
      Match.valueTags(event, {
        // The same id however often the event is delivered, so the issue is taken up once.
        IssueReported: () =>
          Effect.andThen(
            triage.start(source.id, { as: bot }),
            triage.get(source.id).send(started(source.id), { requestId: "start" }),
          ),
        IssueCommented: ({ body, commentId }) =>
          triage.get(source.id).send(replied(body), { requestId: commentId }),
      }).pipe(Effect.orDie);
  }),
);
