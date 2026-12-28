import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";

interface Answer {
  readonly answers: ReadonlyArray<string>;
  readonly rounds: ReadonlyArray<{ readonly total: number; readonly cacheRead: number }>;
}

/**
 * A session at `<url>/<harness>/<model>` (`fixtures/model-sessions`) calls its
 * tools over several turns, and reads what it sent before from the prompt cache.
 *
 * What the Worker signs in with takes a while to be accepted after a deploy,
 * and a turn that failed is not run again: each attempt is a session of its own,
 * `times` more of them, 5 seconds apart.
 */
export const converses = Effect.fn(function* (sessions: string, times = 12) {
  let attempt = 0;
  const { answers, rounds } = yield* Effect.suspend(() =>
    HttpClient.post(`${sessions}/try-${attempt++}`),
  ).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? Effect.map(response.json, (body) => body as unknown as Answer)
        : Effect.flatMap(response.text, (text) => Effect.fail(new Error(text))),
    ),
    Effect.tapError((error) => Effect.logWarning(String(error))),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times }),
  );

  // The tool is off by a thousand: these can only have come from it.
  expect(answers[0]).toContain("1005");
  expect(answers[1]).toContain("1050");
  // Two turns, each a call and an answer.
  expect(rounds.length).toBeGreaterThanOrEqual(4);
  const { total, cacheRead } = rounds.at(-1)!;
  expect(cacheRead / total).toBeGreaterThan(0.8);
});
