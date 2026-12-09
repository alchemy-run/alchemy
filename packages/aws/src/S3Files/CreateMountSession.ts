import type * as s3files from "@distilled.cloud/aws/s3files";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { FileSystem } from "./FileSystem.ts";

/**
 * `CreateMountSession` request with `fileSystemId` injected from the bound
 * {@link FileSystem}.
 */
export interface CreateMountSessionRequest extends Omit<
  s3files.CreateMountSessionRequest,
  "fileSystemId"
> {}

/**
 * Runtime binding for the `CreateMountSession` operation (IAM action
 * `s3files:CreateMountSession` on the file system ARN).
 *
 * A mount session is the connection information for mounting the bound
 * {@link FileSystem} through an endpoint, with no mount target in the
 * client's network. It is a list of endpoints, one per Availability Zone,
 * each with an IP address, a port, and a mount token the client presents when
 * it connects.
 *
 * S3 Files keeps configuring a new file system for about five minutes after
 * it reports `available`. Until it finishes, the call fails with
 * `ConflictException`.
 *
 * The mount helper (`efs-utils` 4.0.0 or later) calls this operation itself
 * when it mounts through an endpoint, so bind it only when your code hands
 * the session to a client that can't call AWS, or checks that a file system
 * is reachable through an endpoint.
 *
 * The session alone doesn't grant access to the data. The principal that
 * connects also needs `s3files:ClientMount` and
 * `s3files-endpoint:ClientMount` (and the matching `ClientWrite` pair to
 * write) on the file system.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.S3Files.CreateMountSessionHttp)`.
 * ### Mounting Without a Mount Target
 * **Example:** Create a mount session
 * ```typescript
 * const createMountSession = yield* AWS.S3Files.CreateMountSession(files);
 *
 * const { endpoints } = yield* createMountSession();
 * for (const endpoint of endpoints ?? []) {
 *   yield* Effect.log(`${endpoint.availabilityZoneId}: ${endpoint.ipv4Address}:${endpoint.port}`);
 * }
 * ```
 *
 * **Example:** Wait for a new file system to finish configuring
 * ```typescript
 * const session = yield* createMountSession().pipe(
 *   Effect.retry({
 *     while: (e) => e._tag === "ConflictException",
 *     schedule: Schedule.spaced("15 seconds"),
 *     times: 30,
 *   }),
 * );
 * ```
 *
 * **Example:** Prefer an Availability Zone
 * ```typescript
 * const session = yield* createMountSession({
 *   preferredAvailabilityZoneId: "use1-az1",
 * });
 * ```
 *
 * **Example:** A session for a client outside AWS
 * ```typescript
 * const session = yield* createMountSession({
 *   networkOrigin: "EXTERNAL_NETWORK",
 * });
 * // the mount token is Redacted; unwrap it only where it is handed over
 * const token = session.endpoints?.[0]?.mountToken;
 * ```
 *
 * @binding
 */
export interface CreateMountSession extends Binding.Service<
  CreateMountSession,
  "AWS.S3Files.CreateMountSession",
  (
    fileSystem: FileSystem,
  ) => Effect.Effect<
    (
      request?: CreateMountSessionRequest,
    ) => Effect.Effect<
      s3files.CreateMountSessionResponse,
      s3files.CreateMountSessionError,
      RuntimeContext
    >
  >
> {}
export const CreateMountSession = Binding.Service<CreateMountSession>(
  "AWS.S3Files.CreateMountSession",
);
