/**
 * Opt-in for tests that create their own Daytona organization. Daytona's v0
 * sync sometimes re-creates an organization right after it is deleted
 * (`from_v0: true`), and only Daytona support can delete that copy, so these
 * tests skip unless DAYTONA_TEST_CREATE_ORGS=1.
 */
export const createOrgs = !!process.env.DAYTONA_TEST_CREATE_ORGS;
