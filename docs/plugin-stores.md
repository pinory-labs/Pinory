# OpenClaw 商店迁移安装

PiAgentUI 里有两条不同的安装线，不能混在一起。

## 两条安装线

### piagent Skill 安装

这是 PiAgent / piagent 自己的 Skill 生态，现有界面里的 Skill 搜索和安装属于这条线：

```text
POST /api/skills/search
POST /api/skills/install
```

这条线继续按 piagent 的 Skill 工具安装，不归插件管理器的 OpenClaw 商店安装器接管。

### OpenClaw 商店迁移安装

插件管理器的在线安装器主要面向 OpenClaw 生态商店，例如：

```text
https://skillhub.cloud.tencent.com/
https://cn.clawhub-mirror.com/
官方 ClawHub
```

这条线的目标不是原样运行 OpenClaw runtime，而是从商店获取 Skill 或插件包，做兼容检查和目录迁移，再落到 PiAgentUI 的目录规则里。

当前已实现安装闭环：

```text
POST /api/plugin-api
pluginId: pi-plugin-manager
apiId: manager
action: openclaw-store-search | openclaw-store-inspect | openclaw-store-install
```

当前支持 ClawHub 官方源和 `cn.clawhub-mirror.com` 镜像源的 OpenClaw 搜索、预检和安装。安装时使用商店下载包，按包内容识别类型：

```text
包含 plugin.json/openclaw.plugin.json  -> 安装为插件
包含 SKILL.md                         -> 安装为 Skill
```

Skill 包会完整写入 `SKILL.md`、references、assets、agents、scripts 等包内文件，并额外写入 PiAgentUI 的 `_piagentui_meta.json`。插件包会写入 extensions 目录；`openclaw.plugin.json` 会转译为 PiAgentUI `plugin.json`，只保留 PiAgentUI 支持的静态字段。腾讯 SkillHub 页面源可配置，但暂未接入可用搜索 API。

如果 OpenClaw skill 包内包含 CommonJS `.js` 脚本但没有自己的 `package.json`，安装器会补一个最小 `package.json`，声明 `type: commonjs`。这样 agent 执行脚本时不会继承 PiAgentUI 主项目的 ESM 包边界；已有 `package.json` 的 skill 保持原样。

如果 OpenClaw skill 的 `SKILL.md` 明确使用 `runtime.conf`，且包里有明显的 `scripts/*cli*.js` 入口，安装器会补一个 `runtime.conf`，使用 `node <skill_dir>/...`。这样 Windows 下不会因为 `python3` 指向 Microsoft Store 占位符而误走失败路径；Node 仍由启动器或系统 PATH 提供。

## 商店源

OpenClaw 商店源由 `pi-plugin-manager` 管理，写入全局或项目 settings。内置源用 `enabledSources` 多选，自定义源用 `customSources` 一行一个：

```json
{
  "plugins": {
    "entries": {
      "pi-plugin-manager": {
        "config": {
          "enabledSources": ["clawhub-cn", "clawhub"],
          "customSources": "my-clawhub:https://example.com"
        }
      }
    }
  }
}
```

内置源：

```text
clawhub-cn   ClawHub 中国镜像
clawhub      ClawHub 官方
```

自定义源格式为：

```text
<source-id>:<base-url>
```

多个自定义源换行填写。搜索时未指定 `sourceId` 会并发搜索所有已选内置源和自定义源；指定 `sourceId` 时只请求该源。后续如果需要认证、镜像优先级、只安装 Skill、只安装插件等能力，再扩展为对象配置。不要一开始把配置界面做成复杂专业表单。

## 搜索

OpenClaw 商店搜索由插件管理器执行：

```text
用户输入关键词，可选 kind=skill/plugin/all
-> 读取 OpenClaw 商店源
-> 未指定 sourceId 时并发请求各商店，指定 sourceId 时只请求该源
-> 标准化结果
-> 显示类型、来源、版本、兼容级别和警告
```

统一结果字段：

```text
id              商店内唯一 ID
sourceId        商店源
kind            skill / plugin / bundle
name            显示名称
description     简介
version         默认安装版本
author          作者或发布者
downloads       下载或安装量
updatedAt       更新时间
compatibility   compatible / migrate / partial / unsupported
warnings        安装前警告
```

搜索只读元数据，不下载包、不执行代码、不写入本地目录。

## 安装前检查

安装必须先预检：

```text
1. 拉取包元数据或 manifest。
2. 判断类型：OpenClaw Skill、OpenClaw 插件、MCP 插件、普通压缩包、未知包。
3. 判断目标作用域：全局或项目。
4. 检查目标是否已存在。
5. 检查依赖、脚本、后台能力、OpenClaw runtime 依赖。
6. 给出兼容级别和警告。
7. 执行安全扫描，返回 scanId/packageHash/securityReport。
8. 用户确认后才安装落盘。
```

兼容级别：

```text
compatible   可直接安装到 PiAgentUI 目录规则
migrate      可转译为 PiAgentUI 目录规则
partial      只能迁移 Skill、MCP、配置等静态部分
unsupported  依赖无法映射的 runtime、hook、provider 或 channel API
```

## 安装落地

OpenClaw Skill 安装目标：

```text
全局：userdata\.pi\skills\<skill-id>
项目：<cwd>\.pi\skills\<skill-id>
```

OpenClaw 插件安装目标：

```text
全局：userdata\.pi\extensions\<plugin-id>
项目：<cwd>\.pi\extensions\<plugin-id>
```

Skill 安装后会进入对应 Skill 目录。插件安装后会进入对应 extensions 目录，但不自动加载；用户选择启用插件后，写入对应作用域的 `settings.json`，再保存并重载当前会话。插件自带 Skill 必须通过插件 manifest 的 `skills` 字段声明，随插件启用状态加载。

## 安全扫描

插件管理器有两个默认配置：

```text
securityScanDefault       安装前安全扫描，默认开启
aiSecurityAnalysisDefault AI 深度分析，默认关闭
```

Agent 在线安装时可以通过对话单次开启扫描或 AI 分析。优先级：

```text
Agent 单次指定 > 插件管理器默认配置 > 系统硬性安全底线
```

系统硬性安全底线不能关闭，包括 zip 路径越界、manifest JSON 合法性和目标目录越界。

安全扫描会检查：

```text
package.json 生命周期脚本
shell 脚本和可执行二进制
child_process / exec / spawn
eval / new Function
环境变量、凭据关键词、cookie、token、api key、.ssh、.aws、.config
curl / wget / powershell / cmd.exe
fetch / axios / WebSocket / sendBeacon / http.request
向外部服务发送敏感数据或 exfiltration 相关描述
base64 解码、异常长编码文本、压缩或混淆代码
直接 IP 地址网络请求
MEMORY.md / USER.md / SOUL.md / IDENTITY.md
浏览器 cookies、Login Data、Local State、sessions
sudo / runas / Set-ExecutionPolicy / chmod 777 等提权或放权命令
额外依赖安装命令
修改工作区之外文件或系统文件的描述
Windows、AppData、/etc、/System、/Library 等系统级路径
MCP、channel、后台服务等高权限声明
```

安装接口规则：

```text
scan 开启时，install 必须带 inspect 返回的 securityScanId。
包 hash 变化、scanId 过期或来源不匹配时拒绝安装。
verdict=block 直接拒绝安装。
verdict=warn 必须带 confirmSecurityWarnings=true。
AI 分析开启时，install 必须带 aiReviewSummary 和 aiReviewVerdict。
```

安装后的 `_piagentui_meta.json` 会记录安全扫描和 AI 分析结果。

## 转译规则

低成本转译：

```text
openclaw.plugin.json -> plugin.json
workspace\skills\<name> -> .pi\skills\<name>
manifest skills -> plugin.json skills
mcp.servers -> plugin.json mcp.servers
serverApis / projectServices -> 原样保留
secrets.permissions -> 原样保留（运行时仍由 PiAgentUI 重新校验）
configSchema / uiHints / configPanel -> 原样保留
channels -> plugin.json channels
contracts -> plugin.json capabilities.contracts
```

需要适配的后台能力：

```text
OpenClaw channel / service 注册 API
```

这类插件可以在迁移时生成 PiAgentUI 入口或挂接薄适配层，把 OpenClaw 风格注册映射到 PiAgentUI 的项目级插件服务规则。适配层只翻译可自然映射的能力，不接管完整 OpenClaw runtime。具体生命周期边界见 `plugin-management.md`。

不自动兼容：

```text
OpenClaw hook relay
OpenClaw provider 自动注册
OpenClaw 权限模型
OpenClaw 安装管理和账号体系
依赖 OpenClaw 特定全局状态的插件
```

## Agent 操作流程

当用户明确要求从 SkillHub、ClawHub 或 OpenClaw 商店安装时，Agent 应走插件管理器流程：

```text
1. 使用本地 PiAgentUI 后端 API，默认 http://127.0.0.1:30143。
2. 调用 /api/plugin-api，传 pluginId=pi-plugin-manager、apiId=manager、action=openclaw-store-search、query、limit、projectId 或 cwd；需要限定类型时传 kind=skill/plugin/all。
3. 展示候选结果、来源、版本、兼容级别和警告。
4. 用户确认目标和安装作用域。
5. 调用 /api/plugin-api，传 action=openclaw-store-inspect，展示安装前详情和 securityReport；用户要求扫描或 AI 分析时传 security.scan=true / security.aiAnalysis=true。
6. 调用 /api/plugin-api，传 action=openclaw-store-install、sourceId、slug、scope、overwrite、projectId 或 cwd，以及 securityScanId、confirmSecurityWarnings、aiReviewSummary、aiReviewVerdict。
7. 展示 install.path、install.installedFiles 和 install.warnings。
8. 如安装的是插件，再询问是否启用；Skill 安装到目录后随资源刷新可用。
```

当用户只是安装 piagent Skill 时，继续走现有 piagent Skill 搜索安装入口，不要绕到 OpenClaw 商店迁移流程。

## 后续接口

插件管理器已补齐 OpenClaw 商店安装接口：

```text
POST   /api/plugin-api
body:  { pluginId: "pi-plugin-manager", apiId: "manager", action: "openclaw-store-search" }
body:  { pluginId: "pi-plugin-manager", apiId: "manager", action: "openclaw-store-inspect" }
body:  { pluginId: "pi-plugin-manager", apiId: "manager", action: "openclaw-store-install" }
```

后续再补：

```text
OpenClaw 插件包安装界面
SkillHub API 适配
```

现有 `/api/skills/search` 和 `/api/skills/install` 属于 piagent Skill 安装线，可以继续保留。
