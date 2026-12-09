# Configure messaging channels

**English** · [简体中文](messaging-channels.zh-CN.md)

Under **Extensions → Plugins → Channels**, select a platform, fill in its settings, enable listening and enable background operation for the plugin. Save and reload. The allowlist must identify the actual sender. An empty allowlist accepts no messages on the international channels below. Network access and permission to invoke the project Agent are separate decisions.

| Channel | Setup | First test |
| --- | --- | --- |
| Telegram | Create a bot with BotFather's `/newbot`; enter its token and the allowed numeric user ID. Don't run another poller or webhook for that bot. | Start a private chat and send text. |
| Discord | Create an app and bot, install it in a shared server and enter its token and the allowed user's ID. Administrator and Message Content privileges are not required for this direct-message flow. | Send a DM to the bot. |
| Slack | Enable Socket Mode, create an `xapp` token with `connections:write`, grant `im:history` and `chat:write`, subscribe to `message.im` and enable App Home messages. Install the app and enter its `xoxb` token and the member ID. | Send text from the app's Messages tab. |
| WhatsApp Business | Configure the Cloud API phone number ID, access token, App Secret and verification token; subscribe to `messages`. | Send text from an allowed `wa_id`. |
| Facebook Messenger | Connect the Page, its ID and access token, App Secret and verification token; subscribe to Page messages. | Test from an allowed Page-scoped user ID. |
| Instagram | Configure the professional account with Instagram Login, account ID, access token, App Secret and verification token; enable messaging and subscribe to `messages`. | Test from an allowed Instagram-scoped user ID. |
| LINE | Configure a Messaging API channel, access token and channel secret; enable its webhook. | Add the official account and message it from an allowed LINE user ID. |
| Microsoft Teams | Enable Teams on a single-tenant Azure Bot; supply app ID, tenant ID and client secret and install the personal app in the tenant. | Allow the member's Entra object ID and send a personal message. |
| Google Chat | Enable Chat API and direct messages. Configure the service account JSON and signing account. The HTTP endpoint audience must exactly match the public URL. | Allow `users/<numeric-id>` and DM from that user. |

Telegram, Discord and Slack make outbound connections. For the other six, reverse-proxy the platform's public HTTPS callback to the listener **in the execution environment that runs it**. Preserve the body, authorization headers, query string and `/pi-channels/<platform-id>` path. Default listener ports: `whatsapp:30232`, `messenger:30233`, `instagram:30234`, `line:30235`, `teams:30236`, `googlechat:30237`. Isolated loopback and host loopback are different. Assign distinct endpoints to different projects; the Pinory administration port need not be public.

A successful credential test does not prove webhook delivery or Agent permission. Send a real text DM from an allowlisted test account and verify the reply. Inspect platform delivery records, subscriptions, listener status and background grants if it fails. WeChat and Feishu have their own platform setup; the additional channels above handle direct text messages.
