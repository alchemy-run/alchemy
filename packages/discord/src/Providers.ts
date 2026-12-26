import { Credentials } from "@distilled.cloud/discord/Credentials";
import { Retry as DiscordRetry } from "@distilled.cloud/discord/Retry";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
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
import { DeployerToken, DeployerTokenProvider } from "./internal/DeployerToken.ts";
import { PublicKey, PublicKeyProvider } from "./internal/PublicKey.ts";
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

export { Credentials };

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
      DeployerToken,
      PublicKey,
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
        DeployerTokenProvider(),
        PublicKeyProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(DiscordRetry, DeployRetry.policy)),
    // The bot token comes from outside (`Discord.botToken`), and lifecycle
    // operations read it from the providers' outputs: pass it through.
    Layer.provideMerge(Credentials.pipe(Effect.service, Layer.effect(Credentials))),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.orDie,
  );

/**
 * Discord providers. They need the bot token to deploy with: provide
 * `Discord.botToken(...)`, and leaving it out is a type error.
 *
 * ```typescript
 * providers: Discord.providers().pipe(
 *   Layer.provide(Discord.botToken(Config.Redacted("DISCORD_BOT_TOKEN"))),
 * ),
 * ```
 */
export const providers = () => (cached ??= make());
