# Interface language and extension translations

**English** · [简体中文](interface-language.zh-CN.md)

For MCP tool names in chat, put `"tools": {"browser/workflow_replay": "Replay workflow"}` under `display` in `pinory-locales/en.json` and translate the value in other languages. Keys are `server/local-tool-name`. Chat uses the interface language, then the English title, then the registered tool label or local name. This does not rename the tool for the model or workflows.

Pinory starts in **English**. To change it, open **Settings → Account → Interface language** and select an installed language or follow your browser. Only the latter uses the browser's language order. Pinory saves both settings to your signed-in account on this installation, so they follow you to another device. **Account default** applies to projects that don't have their own setting. Choose **This project only** to pick a different language without changing the account default. Languages installed only in a project can be selected only for that project. Switch back to **Account default** to remove the override. If a language is unavailable in a project, the interface falls back to English without forgetting the choice.

In **Settings → Extensions**, the language you pick for an app or plugin follows your account within the current project. Choose **Follow Pinory** to remove that override. An app's own settings inside its window are managed by that app.

Changing the language updates safe mode, bundled themes, chat controls, settings and localized extensions. Open apps, unsent messages and unsaved forms are preserved. Chat messages, project files, model output and raw provider diagnostics keep their original language. The separate account center and marketplace remember their own language choices. Model service clients can set `Accept-Language` for service errors.

In English, the sign-in page, sidebar and new conversation workspace show the name **Pinory**. To start a conversation, select **new** in English or **新建** in Simplified Chinese.

An app reads the host's language from `hostContext.locale` on the UI bridge. The Pinory app client exposes it as `AppHostContext.locale`, both on initial connection and in its `changed` callback. A locale grants no permissions. You may follow the host, let users choose a different language, or use a fixed language. Standalone apps can consult the browser and should define their own fallback.

## Add a Pinory language

Pinory reads host translations from disk, including in an installed release. Add the language folder in one of these locations:

| Layer | Location for German |
| --- | --- |
| System, maintained by the installation administrator | `resources/locales/de/` |
| Global, shared by the installation's projects | `userdata/.pi/locales/de/` |
| Project | `<project>/.pi/locales/de/` |

Copy `language.json` from `resources/locales/en/`, set `language` to `de` and `name` to `Deutsch`, and keep the same `sourceVersion`. Copy the JSON files for the strings you need, or provide one file with just the keys you are translating. Preserve placeholders and the shape of plural messages. Reload the page after adding, editing or removing a catalog; no build or service restart is needed.

The server reuses its language directory snapshot for up to two seconds. The browser reuses unchanged dictionaries after checking with the server, and project dictionaries still require a valid session and project access. If you reload immediately after changing files, give the server a moment and reload again.

Within a language tag, an allowed project entry takes precedence over a global entry, then the system entry. Lookup then tries the parent language tag, and finally English. Project files can translate everyday workbench labels, such as `chat` and `draftPlaceholder`; they cannot rename security actions. Sign-in, recovery and security approvals use installation translations. Raw diagnostics do not all have translations.

Themes and extensions own their own translations. They follow Pinory by default, can use an independent language when they offer one, and fall back to English for missing strings. A Pinory language pack does not automatically translate a theme or extension. Theme files live in the theme's `locales/`; the App or plugin package format is described below.

## Publish a language pack

Language packs are optional. Supply an English `name` in `app.json` or `plugin.json` once. The `id` is a stable identifier; never translate it. The main app entry need not repeat its package name. Set an English `label` only for an entry that has a different name.

To translate what the **host** displays, create `pinory-locales/<language>.json` beside the manifest. Use canonical language tags such as `en`, `zh-CN` or `fr-CA`. For example, this entire `pinory-locales/zh-CN.json` localizes a package listing without implementing a multilingual app:

```json
{
  "display": { "name": "知识库", "description": "索引和搜索项目文档。" }
}
```

Put the optional English description in `pinory-locales/en.json` under `display.description`. Other entry names and descriptions belong under `display.apps.<entryId>`. Labels, help and options for host-rendered forms belong under `display.settings`; see [configuration panels](configuration-panels.md). Lookup is per field, from the most specific language tag to its parent, then to the English name or description. An absent description stays empty. A brand that needs no translation can use the manifest name alone.

Build the package with the manifest at the ZIP root and `pinory-locales/` alongside it. Pinory extracts directory metadata from **static JSON** when it builds bundled packages or imports an installation. Changing language uses the existing directory data; it does not start the extension, read project data or call a model. After changing published translations, rebuild and update the package. The host does not inspect your app's private translation format. Include additional private files through the packager's `files` setting when they aren't bundled in the UI.

## Translate the app itself

You may use any translation library. If you opt into Pinory's message format, put `language`, `sourceVersion` and `messages` in the same language file; `display` remains optional:

```json
{
  "language": "en",
  "sourceVersion": "1",
  "messages": {
    "view.title": "Files",
    "view.items": { "one": "{count} file", "other": "{count} files" }
  }
}
```

The app's default catalog must cover its UI keys. Change `sourceVersion` when source text, keys or parameters change. Keep names such as `{count}` and the message type consistent across languages. Plural forms follow `Intl.PluralRules` and require `other`. Format dates and numbers with `Intl.DateTimeFormat` and `Intl.NumberFormat`. Render messages as escaped text, never as HTML or JavaScript.

For each key, try the specific locale before its parent (`fr-CA`, then `fr`). At each level the packaged translation wins; project supplements fill missing keys. Finally use the app's own default language. An app that accepts supplements reads `locales/<language>.json` **inside its own project data**, for example `.pi/data/app.pinory-localized-example/locales/fr.json`. Validate size, locale, version, keys and parameters. Fall back if access is denied, the file is invalid or the version is stale. A project supplement changes an app's internal UI only.

Users may ask an Agent to translate a catalog or explicitly request missing translations in an app. `prepareLocaleSupplement` selects missing static entries, checks returned keys and placeholders, and merges valid entries into the project supplement. Use the normal project model permission and disclose model usage. Send only source catalog text: no conversation, draft, credential or business file. Write only into the extension's project data; changing the locale must never trigger a model call.

## Verify a package

Build and install the [localized app example](examples/localized-app/README.md). Switch language with a draft open and check the listing, description, settings fields, title and app contents. Remove one translated field in a test build, update the package, then confirm that only that field falls back and the draft survives a language switch.

Themes can provide static labels in `locales/<language>.json`. On a host language change, each label uses the exact tag, its parent tags, English, then the theme's declared default, in that order. User content is not translated. See [workspace themes](workspace-themes.md).
