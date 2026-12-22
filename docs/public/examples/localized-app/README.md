# Localized app example

**English** · [简体中文](README.zh-CN.md)

From a Pinory checkout with source dependencies installed, run:

```sh
node docs/public/examples/localized-app/build.mjs
```

[Preview and install](../../extension-contract.md#build-install-and-verify) the resulting `dist` directory, then enable it. The client and backend are bundled; opening the app does not need the host source, an Agent or MCP. This example uses Chinese as its own default to demonstrate app-specific fallback; use English as the default for new examples that follow Pinory's English-first convention.

Open it, enter an unsaved draft, and change Pinory's language. Then choose a language in the app itself. Labels should update without losing the draft. The example bundles English and Simplified Chinese; its **own** default is Chinese, so French initially falls back to Chinese. This choice is independent of Pinory's English default.

To test a project translation, add `locales/fr.json` under `.pi/data/app.pinory-localized-example/` following the [language guide](../../interface-language.md). Reopen the app. Only translated keys change:

```json
{
  "language": "fr",
  "sourceVersion": "1",
  "messages": { "title": "Exemple de langue" }
}
```

Alternatively, select Français and request the missing translations. This explicit action uses the project's default model and counts towards usage; it requires model and data-write permissions. Failure leaves packaged translations available. Once the missing entries are present the button does not call the model again. Supplements follow the app's project data cleanup rules.

The English package name appears only once, as `name` in `app.json`. `pinory-locales/zh-CN.json` uses `display` for the translated listing, description and `main` entry; the English catalog supplies the English description. `messages` in both files is for the app's internal interface. Build preserves these files; import regenerates the host display index.
