/**
 * Request members every operation carries for its headers. Bindings set
 * them, so the request types your code passes leave them out.
 */
export type HeaderMember =
  | "anthropicVersion"
  | "anthropicBeta"
  | "anthropicWorkspaceId"
  | "anthropicUserProfileId";

/** An SDK request without its header members. */
export type Body<Request> = Omit<Request, HeaderMember>;
