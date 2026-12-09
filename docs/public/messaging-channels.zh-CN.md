# 消息通道

[English](messaging-channels.md) · **简体中文**

在扩展管理中选择 **插件 → 通道**。选择平台后，填写该平台的配置，开启监听和插件的后台运行，然后保存并重载。新通道只接收允许名单中用户的文字私信；名单留空不接收消息。使用者会与当前项目的 Agent 对话，只应添加信任的用户。扩展的联网和调用 Agent 权限分别授权。

| 平台 | 平台侧配置 | 验收 |
| --- | --- | --- |
| Telegram | 在官方 @BotFather 的 `/newbot` 获取令牌。填写允许用户的数字 ID。使用长轮询，同一机器人不能同时供其他轮询服务或 Webhook 使用。 | 用户在机器人私信中点 Start 并发送文字。 |
| Discord | 在 Developer Portal 创建应用、取得 Bot token，以 bot 身份安装到共享服务器。打开开发者模式，复制允许用户的 ID。不需要管理员或 Message Content 特权。 | 用户打开机器人私信并发送文字。 |
| Slack | 开启 Socket Mode，创建具备 `connections:write` 的应用级 `xapp` 令牌。添加机器人权限 `im:history`、`chat:write`，订阅 `message.im`，在 App Home 允许用户发送消息。安装或重新安装到工作区，取得 `xoxb` 令牌；复制允许成员的 ID。 | 成员在 App 的 Messages 页发送文字。 |
| 微信、飞书 | 在相应页扫码；飞书也可填写应用凭据，使用长连接或配置 Webhook。 | 确认绑定并保存，然后从平台发送消息。 |
| WhatsApp Business | 使用 Cloud API 的电话号码 ID、访问令牌、Meta App Secret 和自选验证令牌；订阅 `messages`。 | 从允许的 `wa_id` 给商业号码发文字。 |
| Facebook Messenger | 绑定公共主页，填写主页 ID、主页访问令牌、App Secret 和自选验证令牌；为主页订阅 `messages`。 | 从允许的主页范围用户 ID 给主页发私信。 |
| Instagram | 使用 Instagram Login 的专业账号、账号 ID、访问令牌、App Secret 和自选验证令牌；启用消息权限并订阅 `messages`。 | 从允许的 Instagram 范围用户 ID 发私信。 |
| LINE | 创建 Messaging API channel，配置 access token、channel secret，启用 Webhook。 | 加官方账号为好友，从允许的 LINE userId 发消息。 |
| Microsoft Teams | 使用单租户 Azure Bot，启用 Teams 通道，设置应用 ID、租户 ID 和客户端密码，将个人范围的 Teams 应用安装到租户。 | 允许名单填写成员 Entra 对象 ID，在个人聊天中发送文字。 |
| Google Chat | 启用 Chat API 和私信，配置服务账号 JSON。身份验证 audience 选 HTTP endpoint URL，须与公开端点完全一致；从连接配置复制签名账号。 | 将应用设为对测试成员可见，允许名单填写 `users/数字ID`，从私信发文字。 |

Telegram、Discord、Slack 主动连接平台，无需开放入站端口。上表后六项需要公网 HTTPS 回调：把单条回调路径转发到**监听进程所在网络环境**的 `127.0.0.1:端口`，路径保留 `/pi-channels/平台ID`。平台 ID 和默认端口依次为 `whatsapp:30232`、`messenger:30233`、`instagram:30234`、`line:30235`、`teams:30236`、`googlechat:30237`。同机多项目请分配不同端口和公网路径；代理须保留原始请求体、鉴权头和查询参数。隔离系统的回环地址不等于宿主回环地址；没有通向监听进程的代理时，这六项不能收件。无需公开 Pinory 管理端口。

测试已保存的凭据不等于订阅或公网路由已生效。请使用允许名单中的真实账号发送文字，并确认收到 Agent 回复。微信和飞书之外的通道只处理文字私信。未收到回复时，检查后台运行、监听、用户 ID、平台发布状态、联网和调用 Agent 的权限；回调通道还需检查平台回调投递记录。Meta 开发模式只适合平台授权的测试账号，面向公众须满足平台的应用审核要求。
