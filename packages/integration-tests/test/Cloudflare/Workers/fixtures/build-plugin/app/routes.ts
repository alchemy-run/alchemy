// Only the Worker bundle loads this module (the `.graphql` import needs the
// plugin), so the deploy process never imports it.
// @ts-expect-error -- loaded by the `graphql` build plugin
import visits from "./queries/visits.graphql";

export const query = () => visits as string;
export const build = () => __BUILD_INFO__;
