# Local sign-in, online accounts and the marketplace

**English** · [简体中文](service-accounts.zh-CN.md)

Linking an account does not register a marketplace. If your account is connected but no marketplaces appear, ask the account administrator to check that a marketplace connection is verified and active. Then select **Refresh** in the Extension Store to check again immediately. You do not need to unlink the account.

In the Extension Store, **Works in this series** links the original and all visible adaptations. An adaptation can be based on another adaptation; its detail page identifies the exact source release. Each work has its own installation, releases and license. Opening a related work does not install it or replace the original.

Filter by tag, access, runtime and saved items together. Favorites follow your marketplace account between the website and the Extension Store. You can rate free products without downloading them; licensed products require an active qualifying license. Authors cannot rate their own products. Comments appear only when the store enables them. Download and installation rankings count distinct accounts reporting a completed transfer or installation; repeated installs by one account do not increase the rank.

Package downloads start from the marketplace and can also receive verified chunks from other Pinory hosts. Downloading works without uploading. Only marketplace archives are shared. The host keeps its cache outside projects, checks access before installation even on a cache hit, and rechecks partial downloads when you retry. The local administrator can disable uploads or limit retained cache size. A zero limit still allows temporary space for an installation.

The cache limit is not a minimum free-space requirement. Pinory checks the bytes still missing after verification against space available on the host cache drive, accounting for other downloads. If space is short, free space on the host or wait for other downloads to finish and retry. Unpacking and installation also need space in the host temporary directory and the installation destination.

Each marketplace accepts one account system. An account system can connect to several marketplaces; each has its own catalog. Sign in with the account shown for that store to download free packages. An extension may identify its users at runtime without changing the download requirements.

For a licensed release, use the account that holds the license for that product and version. A purchase in one store does not unlock another store's listing. An enterprise can authorize a cloud purchasing account for public extensions. That account cannot be used for Bots: employees use Bots from their own account system, and a public account cannot invoke an enterprise Bot. Publishers can enable peer delivery for free or licensed packages. Each device obtains its own ticket; the official source remains available without peers. Receiving the archive does not grant a runtime license or consume a seat.

Local sign-in works offline. In **Settings → Account → Account details**, select **Rename** beside your username. Enter the new sign-in name and your current password, then select **Save name**. The card shows the new name immediately. Your projects and permissions stay the same. After three unsuccessful attempts from the same network address the host starts a five-second cooldown; further failures double it up to five minutes. Success clears that source’s failures. Behind a reverse proxy the source may be shared. A username is never locked for every device.

If you forget your local password, select **Forgot your password?** on the sign-in page. On the host, run `pinory recover-owner` using the service’s data directory. Recovery revokes existing sessions and preserves projects. See [operator CLI](cli.md) for SSH and Docker. A managed account uses its own account system’s recovery process.

To link an online account, open a project in local mode as the local owner. Choose **Settings → Account → Account details → Link Pinory account** and confirm the link on the account page. Only the local owner in a local-mode project can link or unlink the account or manage its download cache. Isolated projects can use the services already authorized for them.

If the account shows **Connection issue**, try **Refresh account connection** when the service is reachable again. Keep the account linked. If it shows **Authorization expired**, choose **Reconnect** and confirm with the same account.

Pinory ships with a built-in account address (`https://account.pinory.org`) and community mode (`commercial: false`). The installation administrator can override either field in an optional `pinory.system.json` in the installation root, or set `PINORY_SYSTEM_CONFIG` to the file path. Docker deployments can mount the file read-only at `/app/pinory.system.json`. For example, `{"accountUrl":"https://account.example.com"}` changes the account address. Omitted fields keep their built-in defaults. Restart the host after editing the file.

When **Account center** appears next to **Sign out**, use it to visit your account system. On its account overview, select the pencil beside your name to change your name or nickname. Your sign-in email stays the same.

Check which service and account are active before browsing, buying or publishing a package. The host checks package identity, target compatibility and installation scope. An entitlement does not install a package, enable it in a project or grant its runtime permissions. A failed marketplace request may be a service connection problem; changing a local extension permission does not repair a disconnected account service.

Review device sessions in account settings and revoke access no longer needed. Extensions use the scoped service APIs for a discovered source; they do not receive the owner's account credentials or unrestricted control-panel access. See [backend methods](extension-backends.md), [package management](plugin-management.md) and [offline publishing](marketplace-offline-dependencies.md).

For a protected feature, inspect eligibility when it helps the user decide what to open. Acquire the license when work starts, check the capabilities it grants, and renew before `expiresAt` to continue. The merchant’s protected service should verify the signed token, its issuer, audience, version, capabilities and expiry. Release the seat when work ends. Personal projects using the same product on one Pinory share one terminal seat until the last active project releases it. Browsing the catalog and checking eligibility consume no seats.

A personal device can use its activated offline license for the covered version without contacting the account system. If a feature needs online rights, ask for `delivery: "online"` explicitly, including when the device also has an offline license. An enterprise shared purchasing account checks the employee’s current project authorization online even for an activated device license. Renew that decision at the returned expiry.
