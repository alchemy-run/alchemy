import * as Discord from "@alchemy.run/discord";
import { expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

const tags = ["provider:discord", "provider:discord:commands", "unit"];

const greet = Discord.command({
  name: "greet",
  description: "Greet someone",
  options: [
    { type: "string", name: "name", description: "Who", required: true },
    { type: "integer", name: "times", description: "How often" },
  ],
});
const admin = Discord.command({
  name: "admin",
  description: "Admin tools",
  options: [
    {
      type: "subcommand",
      name: "ban",
      description: "Ban a user",
      options: [{ type: "user", name: "user", description: "Who", required: true }],
    },
  ],
});

const route = Discord.commands([
  Discord.handle(greet, ({ options }) =>
    Effect.succeed(Discord.reply(`${options.name} x${options.times ?? 1}`)),
  ),
  Discord.handle(admin, ({ options }) =>
    Effect.succeed(Discord.reply(`ban ${options.ban?.user ?? "nobody"}`)),
  ),
]);

const invoke = (data: Discord.Interaction["data"], type: Discord.Interaction["type"] = 2) =>
  route({ id: "1", application_id: "2", token: "t", type, data });

const content = (response: Discord.InteractionResponse) =>
  (response as { data?: { content?: string } }).data?.content;

it.effect(
  "routes a command to its handler with its options",
  Effect.fn(function* () {
    const one = yield* invoke({
      name: "greet",
      options: [
        { name: "name", type: 3, value: "ada" },
        { name: "times", type: 4, value: 3 },
      ],
    });
    expect(content(one)).toBe("ada x3");
    // An optional option left out is undefined.
    const two = yield* invoke({ name: "greet", options: [{ name: "name", type: 3, value: "bo" }] });
    expect(content(two)).toBe("bo x1");
  }),
  { tags },
);

it.effect(
  "nests a subcommand's options under its name",
  Effect.fn(function* () {
    const response = yield* invoke({
      name: "admin",
      options: [{ name: "ban", type: 1, options: [{ name: "user", type: 6, value: "42" }] }],
    });
    expect(content(response)).toBe("ban 42");
  }),
  { tags },
);

it.effect(
  "answers an unknown command or a component with the fallback",
  Effect.fn(function* () {
    const unknown = yield* invoke({ name: "nope" });
    expect(content(unknown)).toBe("Unknown command.");
    // A button click (type 3) never reaches a command handler.
    const click = yield* invoke({ custom_id: "greet", name: "greet" }, 3);
    expect(content(click)).toBe("Unknown command.");
  }),
  { tags },
);
