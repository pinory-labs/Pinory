# Package a standalone React app

**English** · [简体中文](README.zh-CN.md)

This MIT example includes a standalone checklist app under `standalone/`. Run `npm ci && npm run build:standalone` and serve `standalone-dist` with a static web server. Test the router, form, checklist and lazy-loaded summary. The standalone version saves in browser local storage.

The Pinory version under `src/` changes the bridge implementation to use the public App Bridge and business HTTP for private project storage. It reuses the components, layout, CSS and form logic. Build with `npm run build`, then use the standard app packager. Include the independent React bundle, dynamic chunks, `app.json` and `http.mjs`. Do not import the host's UI or share its React instance.

Install and enter a list item. Switch views or restart the host to verify that submitted data persists through the backend. The sandboxed iframe does not require `allow-same-origin`. See the [platform guide](../../app-platform.md).
