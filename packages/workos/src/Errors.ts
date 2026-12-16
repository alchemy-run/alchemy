import * as Data from "effect/Data";

/**
 * The live WorkOS object conflicts with what the stack asked for in a way
 * reconciliation cannot fix in place (e.g. adopting a webhook endpoint
 * whose signing secret the API will not return, or deleting a system
 * permission). User-recoverable: change the configuration, or delete the
 * existing object and retry. Also raised where the WorkOS API has no
 * delete operation (environment roles, the JWT template).
 */
export class WorkosConflict extends Data.TaggedError("WorkOS.Conflict")<{
  readonly message: string;
}> {}
