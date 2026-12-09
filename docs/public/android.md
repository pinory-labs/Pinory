# Pinory on Android

**English** · [简体中文](android.zh-CN.md)

1. Open your Pinory address in Chrome. On the same network this can be `http://<computer-LAN-IP>:30142/`; use the configured address for a NAS or remotely hosted service. Do not use `localhost` or `127.0.0.1` on the phone.
2. Open the `⋮` menu and select **Add to Home screen** or **Install app**. Confirm, then launch the new icon. You may need to sign in again the first time.
3. **Settings → Add to Home Screen** shows the current address and instructions. If the browser does not offer full installation, it may create a shortcut instead. Plain HTTP does not guarantee a standalone window. Neither option requires a Google Play release.

In the default theme, standalone navigation can show or hide the sidebar, switch between the current assistant's pinned apps and open the current app's chat. Swipe through pinned icons if there are too many to fit. A normal browser tab doesn't show this bottom navigation. Other themes may arrange the actions differently.

## Connect, update or install one app

Your phone must be able to reach the running computer or NAS. Use a configured remote access address away from the LAN. If the address, domain or port changes, recreate the icon. Pinory does not cache conversations, sign-in information or API responses for offline use; reopen or refresh after an update.

To launch one particular app, use **Add to Home Screen** from that app's menu. Its dedicated URL binds a project, app and session. You can choose exclusive mode and whether to show the host's Agent chat panel. The icon uses the app's declared artwork. See the [app platform guide](app-platform.md) for dedicated launches and clearing a conversation.
