# Workspace Theme SDK

This directory is the public authoring surface for workspace themes.

- `theme-sdk-v1.d.ts` is the browser-neutral data and action contract.
- `@pinory/theme-ui/` is an optional React component package built on that
  contract.
- `starter/` is a standalone example project and build script.

A theme may use plain HTML, CSS and JavaScript, or bundle its own framework.
The host does not share its React instance with a theme.
