import * as AI from "@alchemy.run/ai";
import { EntitySessions } from "@alchemy.run/ai/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster/Docker";
import { HarnessLive } from "@alchemy.run/nanocode";
import { EntityStorage } from "@alchemy.run/nanocode/EffectCluster";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

export const database = Cluster.Database("NotesDB");
const pool = Cluster.SwarmPool("NotesPool", {
  replicas: 2,
  dockerfile: `FROM node:26-slim
WORKDIR /app
RUN npm install --ignore-scripts --omit=dev https://github.com/Plana-Solutions/nanocode-ts/releases/download/build-6c7052a/nanocode-ts-6c7052a.tgz
COPY *.mjs /app/
ENV NODE_ENV=production
ENTRYPOINT ["node","/app/runner.mjs"]`,
}).pipe(Layer.provide(database));

class Echo extends AI.Model<Echo>()("echo") {}
const echo = Echo.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.die("Expected streaming"),
      streamText: ({ prompt }) => {
        const notes = prompt.content.flatMap((m) =>
          m.role === "user"
            ? m.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
            : [],
        );
        return Stream.make<Response.StreamPartEncoded[]>(
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: notes.join(", ") },
          { type: "text-end", id: "answer" },
          {
            type: "finish",
            reason: "stop",
            usage: {
              inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        );
      },
    }),
  ),
);
export class Notes extends AI.Process<Notes>()("Notes", {}) {}
const notes = Notes.toLayer({ description: "List the notes so far." })`Repeat the notes.`;
export default EntitySessions(
  "Sessions",
  { main: import.meta.url, pool },
  notes.pipe(
    Layer.provide(AI.DefaultModel(Echo).pipe(Layer.provideMerge(echo))),
    Layer.provide(HarnessLive),
    Layer.provide(EntityStorage),
  ),
);
