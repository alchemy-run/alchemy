import * as Confect from "@alchemy.run/convex/Confect";
import { expect, it } from "@alchemy.run/test";
import { FunctionSpec, GroupSpec } from "@confect/core";
import { DatabaseSchema } from "@confect/server";
import * as FunctionImpl from "@confect/server/FunctionImpl";
import * as GroupImpl from "@confect/server/GroupImpl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const schema = DatabaseSchema.make({});
const impl = FunctionImpl.builder<typeof schema>();
const fields = { name: "save", args: () => ({}), returns: () => Schema.String } as const;
const published = GroupSpec.make().addFunction(FunctionSpec.publicMutation(fields));
const hidden = GroupSpec.make().addFunction(FunctionSpec.internalMutation(fields));
const query = GroupSpec.make().addFunction(FunctionSpec.publicQuery(fields));
const publicLayer = GroupImpl.make(published).pipe(
  Layer.provide(impl.make(published, "save", () => Effect.succeed("saved"))),
  GroupImpl.finalize,
);
const internalLayer = GroupImpl.make(hidden).pipe(
  Layer.provide(impl.make(hidden, "save", () => Effect.succeed("saved"))),
  GroupImpl.finalize,
);
const serve = (spec: typeof published | typeof hidden | typeof query, layer: typeof publicLayer) =>
  Confect.Module()({ main: import.meta.url, spec, schema }, layer).serve("save");

it.effect(
  "Confect serves only functions with the declared visibility and kind",
  () =>
    Effect.sync(() => {
      expect(serve(published, publicLayer)).toMatchObject({ isPublic: true, isMutation: true });
      expect(serve(hidden, internalLayer)).toMatchObject({ isInternal: true, isMutation: true });
      expect(() => serve(hidden, publicLayer)).toThrow('registers "save" as public mutation');
      expect(() => serve(published, internalLayer)).toThrow(
        'registers "save" as internal mutation',
      );
      expect(() => serve(query, publicLayer)).toThrow("spec declares public query");
    }),
  { tags: ["unit", "provider:convex", "local"] },
);
