# Pinory Browser Display

This directory contains the Linux visible-browser display runtime. It starts a
private TigerVNC/Xvnc server, a minimal Xfce desktop, and a local RFB Unix
socket for the browser service. The Node runtime in `../lib/display-runtime.mjs`
owns the process lifecycle and passes the `PINORY_BROWSER_DISPLAY_*` environment
contract to the launcher.

The display is an implementation detail of the built-in browser service. It is
not a plugin, an app, or a second browser worker. Windows and headless Linux
sessions use their regular browser backends and do not need this directory.
