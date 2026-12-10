import * as MotherDuck from "@alchemy.run/motherduck";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import { ordersDive } from "./src/dive.ts";

/**
 * A MotherDuck database with a migration, a Dive that charts it, and a
 * service account that reads it through a share.
 *
 * Deploy with the token of an organization Admin: creating a service
 * account needs one.
 */
export default Alchemy.Stack(
  "MotherDuckDives",
  {
    providers: MotherDuck.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const stage = (yield* Stage).toLowerCase().replace(/[^a-z0-9]/g, "_");

    // Alchemy never deletes a service account, so `username` is yours to
    // choose, and `adopt(true)` lets a deploy after a destroy continue
    // with the account that is still there.
    const reader = yield* MotherDuck.ServiceAccount("Reader", {
      username: `alchemy_example_dives_${stage}`,
    }).pipe(adopt(true));

    // What an app outside this stack signs in with. Read-only.
    const token = yield* MotherDuck.AccessToken("ReaderToken", {
      serviceAccount: reader.username,
      tokenType: "read_scaling",
    });

    const db = yield* MotherDuck.Database("Warehouse", {
      migrations: "./migrations",
    });

    // The database belongs to the deploying user. The share is how the
    // service account gets to read it.
    const share = yield* MotherDuck.Share("WarehouseShare", {
      database: db.name,
      access: "restricted",
      grants: { users: [reader.username] },
    });

    // A Dive is kept on destroy by default. This one is deleted with the
    // stack, so the example leaves nothing behind but the service account.
    const dive = yield* MotherDuck.Dive("Orders", {
      title: `Orders by day (${stage})`,
      description: "Orders and revenue per day",
      content: db.name.pipe(Output.map(ordersDive)),
    }).pipe(RemovalPolicy.destroy());

    return {
      reader: reader.username,
      tokenName: token.name,
      database: db.name,
      share: share.name,
      shareUrl: share.url,
      diveId: dive.id,
      diveUrl: dive.url,
    };
  }),
);
