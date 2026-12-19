import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const day = 86_400_000;

export class JobArmed extends Domain.Event("JobArmed", { deadline: Schema.Int }) {}
export class JobFired extends Domain.Event("JobFired", {}) {}
export class JobDoneLate extends Domain.Event("JobDoneLate", {}) {}

export class ArmJob extends Domain.Command("ArmJob", {
  input: { id: Schema.String },
  events: [JobArmed],
}) {}
export class FireJob extends Domain.Command("FireJob", {
  input: { id: Schema.String },
  events: [JobFired],
}) {}
/** Done by a caller: records that it was done after the deadline, when it was. */
export class FinishJob extends Domain.Command("FinishJob", {
  input: { id: Schema.String },
  events: [JobDoneLate],
}) {}

/**
 * A job armed with a deadline a day out, fired by a schedule at the deadline. The fire is
 * meant to come first, so nothing is ever done late: but a scheduled command lands when it
 * is due or after, and a caller can finish the job in between.
 */
export class Job extends Domain.Aggregate("Job", {
  id: Schema.String,
  state: Schema.Struct({
    deadline: Schema.NullOr(Schema.Int),
    fired: Schema.Boolean,
    late: Schema.Boolean,
  }),
  initial: { deadline: null, fired: false, late: false },
  invariants: {
    NeverDoneLate: (job) => !job.late,
  },
  commands: [ArmJob, FireJob, FinishJob],
  keyOf: (cmd) => cmd.id,
  decide: {
    ArmJob: (job, _, { now }) =>
      job.deadline === null ? [new JobArmed({ deadline: DateTime.toEpochMillis(now) + day })] : [],
    FireJob: (job) => (job.deadline !== null && !job.fired ? [new JobFired({})] : []),
    FinishJob: (job, _, { now }) =>
      job.deadline !== null && !job.fired && DateTime.toEpochMillis(now) >= job.deadline
        ? [new JobDoneLate({})]
        : [],
  },
  evolve: {
    JobArmed: (job, event) => ({ ...job, deadline: event.deadline }),
    JobFired: (job) => ({ ...job, fired: true }),
    JobDoneLate: (job) => ({ ...job, late: true }),
  },
}) {}

/** Fires the job at its deadline. */
export class Fire extends Domain.Policy("Fire", { from: Job, on: [JobArmed] }) {}
export const FireLive = Fire.toLayer(
  Effect.gen(function* () {
    const jobs = yield* Job;
    return Effect.fn(function* ({ source, event }) {
      yield* jobs.schedule(new FireJob({ id: source.id }), {
        at: DateTime.makeUnsafe(event.deadline),
      });
    });
  }),
);

export class Jobs extends Domain.Model("Jobs", { aggregates: [Job], policies: [Fire] }) {}

export class JobsApi extends Domain.Api("JobsApi", {
  model: Jobs,
  commands: ["ArmJob", "FinishJob"],
  views: [],
  streams: [],
  queries: [],
}) {}
