import * as Anthropic from "@alchemy.run/anthropic";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";

/**
 * A workspace can be archived but never deleted, and an archived one stays
 * in the organization for good. So the suites that need a workspace to put
 * members and limits in share one standing workspace: every run adopts it
 * and retains it, and every suite declares it with these same props, so no
 * two stacks ever disagree about it.
 */
export const STANDING_WORKSPACE = "alchemy-test-standing";

export const StandingWorkspace = Anthropic.Workspace("Standing", {
  name: STANDING_WORKSPACE,
}).pipe(adopt(true), RemovalPolicy.retain());
