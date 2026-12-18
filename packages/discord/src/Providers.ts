import { Retry as DiscordRetry } from "@distilled.cloud/discord/Retry";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Application, ApplicationProvider } from "./Application.ts";
import { ApplicationCommand, ApplicationCommandProvider } from "./ApplicationCommand.ts";
import { ApplicationEmoji, ApplicationEmojiProvider } from "./ApplicationEmoji.ts";
import { AutoModerationRule, AutoModerationRuleProvider } from "./AutoModerationRule.ts";
import { Bot, BotProvider } from "./Bot.ts";
import { Channel, ChannelProvider } from "./Channel.ts";
import { ChannelFollower, ChannelFollowerProvider } from "./ChannelFollower.ts";
import { Emoji, EmojiProvider } from "./Emoji.ts";
import { EventWebhook, EventWebhookProvider } from "./EventWebhook.ts";
import { Guild, GuildProvider } from "./Guild.ts";
import { GuildSettings, GuildSettingsProvider } from "./GuildSettings.ts";
import { GuildTemplate, GuildTemplateProvider } from "./GuildTemplate.ts";
import { InteractionsEndpoint, InteractionsEndpointProvider } from "./InteractionsEndpoint.ts";
import { noAmbientCredentials } from "./internal/Discord.ts";
import { Invite, InviteProvider } from "./Invite.ts";
import { MemberRole, MemberRoleProvider } from "./MemberRole.ts";
import { Onboarding, OnboardingProvider } from "./Onboarding.ts";
import { PermissionOverwrite, PermissionOverwriteProvider } from "./PermissionOverwrite.ts";
import { Role, RoleProvider } from "./Role.ts";
import {
  RoleConnectionMetadata,
  RoleConnectionMetadataProvider,
} from "./RoleConnectionMetadata.ts";
import { ScheduledEvent, ScheduledEventProvider } from "./ScheduledEvent.ts";
import {
  ScheduledEventException,
  ScheduledEventExceptionProvider,
} from "./ScheduledEventException.ts";
import { SoundboardSound, SoundboardSoundProvider } from "./SoundboardSound.ts";
import { StageInstance, StageInstanceProvider } from "./StageInstance.ts";
import { Sticker, StickerProvider } from "./Sticker.ts";
import { Webhook, WebhookProvider } from "./Webhook.ts";
import { WelcomeScreen, WelcomeScreenProvider } from "./WelcomeScreen.ts";
import { Widget, WidgetProvider } from "./Widget.ts";

export { Credentials } from "@distilled.cloud/discord/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Discord") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

let cached: ReturnType<typeof make> | undefined;

const make = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Application,
      ApplicationCommand,
      ApplicationEmoji,
      AutoModerationRule,
      Bot,
      Channel,
      ChannelFollower,
      Emoji,
      EventWebhook,
      GuildSettings,
      GuildTemplate,
      InteractionsEndpoint,
      Invite,
      MemberRole,
      Onboarding,
      PermissionOverwrite,
      Role,
      RoleConnectionMetadata,
      ScheduledEvent,
      ScheduledEventException,
      SoundboardSound,
      StageInstance,
      Sticker,
      Webhook,
      WelcomeScreen,
      Widget,
      Guild,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ApplicationProvider(),
        ApplicationCommandProvider(),
        ApplicationEmojiProvider(),
        AutoModerationRuleProvider(),
        BotProvider(),
        ChannelProvider(),
        ChannelFollowerProvider(),
        EmojiProvider(),
        EventWebhookProvider(),
        GuildSettingsProvider(),
        GuildTemplateProvider(),
        InteractionsEndpointProvider(),
        InviteProvider(),
        MemberRoleProvider(),
        OnboardingProvider(),
        PermissionOverwriteProvider(),
        RoleProvider(),
        RoleConnectionMetadataProvider(),
        ScheduledEventProvider(),
        ScheduledEventExceptionProvider(),
        SoundboardSoundProvider(),
        StageInstanceProvider(),
        StickerProvider(),
        WebhookProvider(),
        WelcomeScreenProvider(),
        WidgetProvider(),
        GuildProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(DiscordRetry, DeployRetry.policy)),
    // No ambient credentials: each call runs with the credentials of the bot
    // its resource names (`bot`).
    Layer.provideMerge(noAmbientCredentials),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.orDie,
  );

/**
 * Discord providers. There are no Discord credentials to configure: every
 * resource takes a `bot` (`Discord.Bot`), and calls Discord with its token.
 */
export const providers = () => (cached ??= make());
