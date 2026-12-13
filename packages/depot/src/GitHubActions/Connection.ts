import * as Api from "@distilled.cloud/depot/github-actions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** Find the authorized runner installation for a GitHub account. */
export const findConnection = (account: string) =>
  Api.listGithubActionsConnections.items({}).pipe(
    Stream.filter((connection) => connection.account.toLowerCase() === account.toLowerCase()),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

/** Request a signed link for a GitHub owner to approve the Depot Runners app. */
export const createInstallationUrl = Api.createGithubActionsInstallationUrl;
