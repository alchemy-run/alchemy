import type * as efs from "@distilled.cloud/aws/efs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { FileSystem } from "./FileSystem.ts";

/**
 * `CreateMountSession` request with `FileSystemId` injected from the bound
 * {@link FileSystem}.
 */
export interface CreateMountSessionRequest extends Omit<
  efs.CreateMountSessionRequest,
  "FileSystemId"
> {}

/**
 * Runtime binding for the `CreateMountSession` operation (IAM action
 * `elasticfilesystem:CreateMountSession` on the file system ARN).
 *
 * A mount session is the connection information for mounting the bound
 * {@link FileSystem} through EFS Endpoints, with no mount target in the
 * client's network. It is a list of endpoints, one per Availability Zone,
 * each with an IP address, a port, and a mount token the client presents when
 * it connects. The file system must be `available`.
 *
 * The EFS mount helper (`efs-utils` 4.0.0 or later) calls this operation
 * itself when it mounts through an endpoint, so bind it only when your code
 * hands the session to a client that can't call AWS, or checks that a file
 * system is reachable through EFS Endpoints.
 *
 * The session alone doesn't grant access to the data. The principal that
 * connects also needs `elasticfilesystem:ClientMount` and
 * `elasticfilesystem-endpoint:ClientMount` (and the matching `ClientWrite`
 * pair to write) on the file system.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.EFS.CreateMountSessionHttp)`.
 * ### Mounting Without a Mount Target
 * **Example:** Create a mount session
 * ```typescript
 * const createMountSession = yield* AWS.EFS.CreateMountSession(files);
 *
 * const { Endpoints } = yield* createMountSession();
 * for (const endpoint of Endpoints ?? []) {
 *   yield* Effect.log(`${endpoint.AvailabilityZoneId}: ${endpoint.Ipv4Address}:${endpoint.Port}`);
 * }
 * ```
 *
 * **Example:** Prefer an Availability Zone
 * ```typescript
 * const session = yield* createMountSession({
 *   PreferredAvailabilityZoneId: "use1-az1",
 * });
 * ```
 *
 * **Example:** A session for a client outside AWS
 * ```typescript
 * const session = yield* createMountSession({
 *   NetworkOrigin: "EXTERNAL_NETWORK",
 * });
 * // the mount token is Redacted; unwrap it only where it is handed over
 * const token = session.Endpoints?.[0]?.MountToken;
 * ```
 *
 * @binding
 */
export interface CreateMountSession extends Binding.Service<
  CreateMountSession,
  "AWS.EFS.CreateMountSession",
  (
    fileSystem: FileSystem,
  ) => Effect.Effect<
    (
      request?: CreateMountSessionRequest,
    ) => Effect.Effect<efs.CreateMountSessionResponse, efs.CreateMountSessionError, RuntimeContext>
  >
> {}
export const CreateMountSession = Binding.Service<CreateMountSession>("AWS.EFS.CreateMountSession");
