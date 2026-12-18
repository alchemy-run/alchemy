import * as Effect from "effect/Effect";
import type { ApplicationCommandProps, CommandOption } from "./ApplicationCommand.ts";
import {
  reply,
  type Interaction,
  type InteractionOption,
  type InteractionResponse,
} from "./Interactions.ts";

/** The value a filled-in option of type `O` carries. */
type OptionValue<O> = O extends { readonly type: "subcommand" | "subcommandGroup" }
  ? OptionsOf<O extends { readonly options: infer Os } ? Os : []>
  : O extends { readonly choices: ReadonlyArray<{ readonly value: infer V }> }
    ? V
    : O extends { readonly type: "string" }
      ? string
      : O extends { readonly type: "integer" | "number" }
        ? number
        : O extends { readonly type: "boolean" }
          ? boolean
          : // user, channel, role, mentionable and attachment options carry an id
            string;

/**
 * The options of a command, by name: required options are always present,
 * optional ones and subcommands may be `undefined`.
 */
export type OptionsOf<Os> =
  Os extends ReadonlyArray<CommandOption>
    ? {
        readonly [O in Os[number] as O["name"]]: O extends {
          readonly required: true;
          readonly type: Exclude<CommandOption["type"], "subcommand" | "subcommandGroup">;
        }
          ? OptionValue<O>
          : OptionValue<O> | undefined;
      }
    : {};

declare const OptionsType: unique symbol;

/**
 * A command's definition: the props of its `ApplicationCommand`, typed so a
 * handler knows its options. Make one with {@link command}.
 */
export type CommandDefinition<
  Os extends ReadonlyArray<CommandOption> = ReadonlyArray<CommandOption>,
> = ApplicationCommandProps & { readonly [OptionsType]?: Os };

/**
 * Define a command once, for both its `ApplicationCommand` and its handler.
 * The definition is the command's props; {@link handle} reads its option
 * types from it.
 */
export const command = <const Os extends ReadonlyArray<CommandOption> = []>(
  props: Omit<ApplicationCommandProps, "options"> & { readonly options?: Os },
): CommandDefinition<Os> => props as unknown as CommandDefinition<Os>;

/** What a command handler receives. */
export interface CommandInvocation<Os> {
  /** The filled-in options, typed from the command's definition. */
  readonly options: OptionsOf<Os>;
  /** The whole interaction (who invoked it, where, its token). */
  readonly interaction: Interaction;
}

/** A command's handler, made by {@link handle}. */
export interface CommandHandler<Req = never> {
  readonly name: string;
  readonly run: (interaction: Interaction) => Effect.Effect<InteractionResponse, never, Req>;
}

const optionValues = (options: ReadonlyArray<InteractionOption> | undefined) => {
  const values: Record<string, unknown> = {};
  for (const option of options ?? []) {
    // 1 subcommand, 2 subcommand group: their own options, nested
    values[option.name] =
      option.type === 1 || option.type === 2 ? optionValues(option.options) : option.value;
  }
  return values;
};

/** Handle one command: the handler gets its options, typed from the definition. */
export const handle = <Os extends ReadonlyArray<CommandOption>, Req = never>(
  definition: CommandDefinition<Os>,
  handler: (invocation: CommandInvocation<Os>) => Effect.Effect<InteractionResponse, never, Req>,
): CommandHandler<Req> => ({
  name: definition.name,
  run: (interaction) =>
    handler({
      interaction,
      options: optionValues(interaction.data?.options) as OptionsOf<Os>,
    }),
});

/**
 * Route interactions to command handlers by command name, for
 * `consumeInteractions`. An interaction no handler matches (an unknown
 * command, a button, a modal) gets `fallback`, by default an ephemeral
 * "Unknown command." reply.
 */
export const commands = <Handlers extends ReadonlyArray<CommandHandler<any>>, Req = never>(
  handlers: Handlers,
  fallback?: (interaction: Interaction) => Effect.Effect<InteractionResponse, never, Req>,
) => {
  const byName = new Map(handlers.map((h) => [h.name, h] as const));
  return (
    interaction: Interaction,
  ): Effect.Effect<
    InteractionResponse,
    never,
    Req | (Handlers[number] extends CommandHandler<infer R> ? R : never)
  > => {
    const handler =
      interaction.type === 2 && interaction.data?.name !== undefined
        ? byName.get(interaction.data.name)
        : undefined;
    if (handler !== undefined) return handler.run(interaction);
    return fallback
      ? fallback(interaction)
      : Effect.succeed(reply("Unknown command.", { ephemeral: true }));
  };
};
