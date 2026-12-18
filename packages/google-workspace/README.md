# @alchemy.run/google-workspace

Google Workspace users, groups, organizational units and domains for [Alchemy](https://alchemy.run), managed through the Admin SDK Directory API.

```sh
npm install alchemy @alchemy.run/google-workspace @alchemy.run/gcp effect
```

```ts
import * as Alchemy from "alchemy";
import * as GoogleWorkspace from "@alchemy.run/google-workspace";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export default Alchemy.Stack(
  "Company",
  { providers: GoogleWorkspace.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const engineering = yield* GoogleWorkspace.OrgUnit("Engineering", { name: "Engineering" });
    const ada = yield* GoogleWorkspace.User("Ada", {
      primaryEmail: "ada@example.com",
      givenName: "Ada",
      familyName: "Lovelace",
      orgUnitPath: engineering.orgUnitPath,
      password: Redacted.make("correct-horse-battery-staple"),
      changePasswordAtNextLogin: true,
    });
    const team = yield* GoogleWorkspace.Group("Team", { email: "engineering@example.com" });
    yield* GoogleWorkspace.GroupMember("AdaInTeam", {
      group: team.groupId,
      email: ada.primaryEmail,
    });
  }),
);
```

Alchemy acts as a Workspace administrator through a service account with domain-wide delegation, and signs its tokens through IAM Credentials, so no service-account key is downloaded:

```sh
alchemy profile edit --add GCP              # the identity that signs (gcloud login or a key)
alchemy profile edit --add GoogleWorkspace  # the delegated service account + the admin to act as
```

Setup, scopes and the Admin console steps: [alchemy.run/providers/GoogleWorkspace](https://alchemy.run/providers/GoogleWorkspace/User).
