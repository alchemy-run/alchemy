import * as Effect from "effect/Effect";

// A driver can wait indefinitely for a checked-out client or a socket close.
// Bound the scope's wait and preserve the result of the execution.
export const endPool = (driver: string, pool: { end(): Promise<void> }) =>
  Effect.tryPromise(() => pool.end()).pipe(
    Effect.timeout("1 second"),
    Effect.catch((error) => Effect.logDebug(`${driver} pool end failed`, error)),
  );
