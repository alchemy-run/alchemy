import { HarnessError } from "@alchemy.run/ai/Harness";
import { messageOf } from "alchemy/Util/error";
import * as Data from "effect/Data";

export class AuthorizationError extends Data.TaggedError("AuthorizationError")<{
  readonly message: string;
  readonly status?: number;
}> {}
export class ModelUnavailable extends Data.TaggedError("ModelUnavailable")<{
  readonly model: string;
  readonly detail?: string;
}> {
  override get message() {
    return this.detail ?? "Model unavailable on this runner: " + this.model;
  }
}
export class UnsupportedAttachment extends Data.TaggedError("UnsupportedAttachment")<{
  readonly mediaType: string;
  readonly model: string;
  readonly detail: string;
}> {
  override get message() {
    return this.detail;
  }
}
export class StorageError extends Data.TaggedError("StorageError")<{
  readonly cause: unknown;
}> {
  override get message() {
    return messageOf(this.cause);
  }
}
export class RecoveryError extends Data.TaggedError("RecoveryError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** The session was deleted. Another may have its key by now. */
export class SessionDeleted extends Data.TaggedError("SessionDeleted")<{}> {
  override get message() {
    return "Session was deleted";
  }
}

export const harnessError = (
  cause: AuthorizationError | SessionDeleted | ModelUnavailable | StorageError | RecoveryError,
) => new HarnessError({ message: cause.message, cause });
export const storageError = (cause: unknown) => harnessError(new StorageError({ cause }));
