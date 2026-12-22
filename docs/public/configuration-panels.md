# Extension settings and custom panels

**English** · [简体中文](configuration-panels.zh-CN.md)

Declare ordinary configuration fields in the package's schema so the host can render, validate and save them. Provide field labels, help and translated choices in `display.settings` if needed. Use a custom panel for workflows a field form cannot represent, such as browsing memory records. A settings panel, auxiliary panel and main app view have different contexts.

Keep form edits as a draft until the settings flow commits them. Submit changes through the supported configuration patch operation; do not write the host settings file directly, replace unrelated entries, or edit the identity of the calling package. Update the open form when the host accepts or rejects a change. Let host scope and authorization govern the operation.

React to context notifications, including changes to locale, without destroying unsaved input. A UI bridge handshake is not a connection to an MCP backend. Resolve private data and privileged operations through the backend under the current identity. See [interface language](interface-language.md), [app interfaces](app-platform.md) and [plugin management](plugin-management.md).

Same-origin panels receive `{ type: "pinory:panel-locale", locale }` from the parent after loading and when the language changes. Check both `event.source === window.parent` and `event.origin === location.origin`. Use the language tag for formatting and look up each label in the requested language, its parent language and then English. Update the mounted page, including its `lang` and accessible labels. Bundle your panel's own translations into its HTML; the host does not serve arbitrary plugin files.
