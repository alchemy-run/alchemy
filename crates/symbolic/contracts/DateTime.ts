// effect/DateTime, as the prover reads it: a moment is what it holds, and the solver knows it
// by the milliseconds since the epoch it is at.

export const toEpochMillis = (self) => self.epochMilliseconds;
