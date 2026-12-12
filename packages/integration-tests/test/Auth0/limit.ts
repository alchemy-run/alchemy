import type { Limit } from "@alchemy.run/test";

/**
 * Every live Auth0 test and deploy hook holds one permit, across all files,
 * so the suite never has more than this many cases driving the tenant's
 * Management API at once. The tenant's global rate limit is a burst of 10
 * requests: past a few concurrent cases it answers 429 so often that tests
 * spend their timeouts waiting. Tests queue for a permit without it
 * counting against their timeouts.
 */
export const auth0Api: Limit = {
  label: "auth0-api",
  permits: Number(process.env.ALCHEMY_TEST_AUTH0_PERMITS ?? 4),
};

/**
 * The tenant holds at most 11 applications, 3 of them standing (the tests'
 * own Machine to Machine application, the Default App, "All
 * Applications"): creating a 12th fails with 403 "You reached the limit of
 * entities of this type for this tenant". So at most 8 test applications
 * exist at once. Every test or hook that creates applications (directly, or
 * through a binding's host identity) holds one of these 2 permits as
 * `exclusive`, keeps at most 4 alive while it holds it, and deletes them
 * before it lets go.
 */
export const auth0Applications: Limit = { label: "auth0-applications", permits: 2 };

/**
 * Batch binding fixtures: their Action runs on every client-credentials
 * token of the tenant, so one batch runs at a time, and its applications
 * count against {@link auth0Applications}.
 */
export const batchExclusive = ["auth0:credentials-exchange", auth0Applications] as const;
