import { resolve4, resolveNs, Resolver } from "node:dns/promises";
import { expect } from "@alchemy.run/test";
import type * as Test from "@alchemy.run/test/Alchemy";
import { getProject } from "@distilled.cloud/prisma/management";
import * as Retry from "@distilled.cloud/prisma/Retry";
import { createUrlCheck, getUrl } from "@distilled.cloud/prisma/unstable/management";
import { isActionState, State } from "alchemy/State/State";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/** Poll `read` (true = gone) until it reports gone, then assert it. */
export const expectGone = <E, R>(read: Effect.Effect<boolean, E, R>) =>
  read.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      times: 8,
      until: (gone) => gone,
    }),
    Effect.tap((gone) => Effect.sync(() => expect(gone).toBe(true))),
  );

export const expectProjectGone = (id: string) =>
  expectGone(
    getProject({ id }).pipe(
      Effect.as(false),
      Effect.catchTag("NotFound", () => Effect.succeed(true)),
    ),
  );

/** Drop a resource's state row, as if the state store lost it. The cloud resource stays. */
export const forgetState = (stack: Test.ScratchStack, fqn: string) =>
  Effect.gen(function* () {
    const state = yield* yield* State;
    yield* state.delete({ stack: stack.name, stage: stack.stage, fqn });
  }).pipe(Effect.provide(stack.state));

/** Overwrite fields of a created resource's persisted attributes. */
export const patchStateAttr = (
  stack: Test.ScratchStack,
  fqn: string,
  patch: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const state = yield* yield* State;
    const address = { stack: stack.name, stage: stack.stage, fqn };
    const stored = yield* state.get(address);
    if (!stored || isActionState(stored) || stored.status !== "created") {
      return yield* Effect.die(new Error(`Expected a created state row for '${fqn}'`));
    }
    yield* state.set({
      ...address,
      value: { ...stored, attr: { ...(stored.attr as object), ...patch } },
    });
  }).pipe(Effect.provide(stack.state));

/** Run an effect that must fail; return its failure and defect values and the printed cause. */
export const failureOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flatMap(() => Effect.die(new Error("Expected the deploy to fail"))),
    Effect.catchCause((cause) =>
      Effect.succeed({
        errors: cause.reasons.flatMap((reason) =>
          Cause.isFailReason(reason)
            ? [reason.error]
            : Cause.isDieReason(reason)
              ? [reason.defect]
              : [],
        ),
        text: Cause.pretty(cause),
      }),
    ),
  );

/**
 * Turn a created row into an interrupted create: status `creating`, no
 * attributes, same instance ID. The next deploy must recover the resource.
 */
export const markCreating = (stack: Test.ScratchStack, fqn: string) =>
  Effect.gen(function* () {
    const state = yield* yield* State;
    const address = { stack: stack.name, stage: stack.stage, fqn };
    const stored = yield* state.get(address);
    if (!stored || isActionState(stored) || stored.status !== "created") {
      return yield* Effect.die(new Error(`Expected a created state row for '${fqn}'`));
    }
    const { attr: _attr, ...creating } = stored;
    yield* state.set({ ...address, value: { ...creating, status: "creating" } as never });
  }).pipe(Effect.provide(stack.state));

/** Reads the RoutingUrl every 15 seconds until it is `active`, at most 6 minutes. */
export const pollUntilActive = (id: string) =>
  getUrl({ id }).pipe(
    Effect.map(({ data }) => data),
    Effect.repeat({
      schedule: Schedule.spaced("15 seconds"),
      until: (data) => data.status === "active",
      times: 24,
    }),
  );

/**
 * For a hostname whose records were published by hand: asks Prisma to check
 * it once, only when the resource itself would (no custom domain, and Prisma
 * has not seen a record), then only reads it. A check on a failed certificate
 * orders a new one, and a workspace may order only 10 an hour.
 */
export const checkOnceThenPollUntilActive = (id: string) =>
  getUrl({ id }).pipe(
    Effect.flatMap(({ data }) =>
      data.customDomain === null &&
      (data.state === "not_verified" || data.state === "waiting_for_dns")
        ? createUrlCheck({ id }).pipe(Retry.none, Effect.ignore)
        : Effect.void,
    ),
    Effect.andThen(pollUntilActive(id)),
  );

class RecordNotPublished extends Data.TaggedError("RecordNotPublished")<{
  readonly server: string;
  readonly type: "CNAME" | "TXT";
  readonly name: string;
}> {}

const trimDot = (value: string) => value.replace(/\.$/, "").toLowerCase();

/** Wait until every authoritative nameserver of `zone` answers each CNAME or TXT record. */
export const waitForAuthoritativeRecords = (
  zone: string,
  records: ReadonlyArray<{ type?: string; name: string; value: string }>,
) =>
  Effect.gen(function* () {
    const nameServers = yield* Effect.tryPromise(() => resolveNs(zone)).pipe(Effect.orDie);
    const servers = (yield* Effect.forEach(nameServers, (ns) =>
      Effect.tryPromise(() => resolve4(ns)).pipe(Effect.orDie),
    )).flat();
    yield* Effect.forEach(servers, (server) =>
      Effect.forEach(records, (record) =>
        Effect.gen(function* () {
          const type = record.type === "TXT" ? "TXT" : "CNAME";
          const resolver = yield* Effect.sync(() => {
            const r = new Resolver();
            r.setServers([server]);
            return r;
          });
          const answers = yield* Effect.tryPromise(() =>
            type === "TXT"
              ? resolver.resolveTxt(record.name).then((rows) => rows.map((row) => row.join("")))
              : resolver.resolveCname(record.name),
          ).pipe(Effect.orElseSucceed(() => [] as string[]));
          const expected = type === "TXT" ? record.value : trimDot(record.value);
          if (!answers.some((answer) => (type === "TXT" ? answer : trimDot(answer)) === expected)) {
            return yield* Effect.fail(new RecordNotPublished({ server, type, name: record.name }));
          }
        }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 })),
      ),
    );
  });

/** The regional switchboard a custom hostname CNAMEs to, from the app's endpoint. */
export const switchboardOf = (endpoint: string | undefined) => {
  const host = (endpoint ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const dot = host.indexOf(".");
  return dot < 0 ? host : `switchboard${host.slice(dot)}`;
};
