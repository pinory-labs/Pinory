# Pinory on iPhone and iPad

**English** · [简体中文](iphone.zh-CN.md)

Add Pinory to your home screen to open it without the Safari address bar. You don't need a developer account, an App Store listing or a signed native package.

1. In Safari, open the Pinory URL reachable from your phone, such as `http://<computer-LAN-IP>:30142/`. For a NAS or production host, use its configured address. `localhost` on the phone refers to the phone.
2. Tap **Share → Add to Home Screen**. Scroll through the actions if needed. If offered, leave **Open as Web App** on and tap **Add**.
3. Open the new icon. You may need to sign in once. **Settings → Add to Home Screen** also shows the current address and instructions.

In the default mobile theme, standalone navigation gives access to settings, pinned apps and the current app's conversation. Swipe horizontally to reach additional pinned apps. An ordinary browser tab does not have this standalone navigation. Other themes may arrange these actions differently.

## Open a single app

In the app menu, choose **Add to Home Screen**, select exclusive mode and choose whether to enable the Agent conversation panel. Copy the complete link into Safari and add it to the home screen. iOS does not let an existing web app install another directly.

After sign-in, the new icon opens its bound project, app and session. Exclusive mode shows the app and its menu without the usual workspace navigation or close button. Make separate icons for separate sessions if needed. Clearing the session permanently deletes its messages and branches; it keeps the empty session and the app's business data. See [app platform](app-platform.md).

## Connect and update

Keep the Pinory host running and reachable. Use a configured remote address away from the LAN. If the host address or port changes, add the icon again using the new URL. Refresh before adding the icon if you used an earlier browser shortcut.

Pinory is an online web app: it does not cache chat, sign-in information or API responses for offline use. Reopen or refresh to load a service update. Safari can add a LAN HTTP address to the home screen; this does not give it all the capabilities associated with HTTPS, such as service workers or push. Installation prompts vary with iOS and iPadOS versions.
