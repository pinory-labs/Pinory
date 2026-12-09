# Use credentials without putting secrets in chat

**English** · [简体中文](secrets.zh-CN.md)

Store a `SecretRef` where configuration needs to name a credential. Resolve it through the host at execution time. A workflow, skill, run record, trace or conversation should retain only the reference. Do not interpolate plaintext passwords, tokens or private keys into prompts, tool results or logs.

```json
{
  "source": "provider",
  "provider": "local",
  "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
}
```

## Providers and approval

A registered provider owns its namespace and resolves its references. A package declares the secret uses it needs; installation or a general network grant does not approve any particular credential. At execution the host checks the actual project, caller, action, requested account/field and purpose. User confirmation and unlocking a locked vault are separate steps. A background task that lacks the grant cannot silently unlock a vault.

The local credentials plugin provides the local vault. Create or unlock it from its settings panel, create an entry, then use the generated reference where a credential is required. A request may ask for a username, password or both; inspect which fields and operation you are approving. Use temporary credentials for one-off work instead of saving them as a persistent project setting.

## Deployment and scope

Keep encrypted vault files in their allocated data scope. A locked vault is not made available merely by granting access to its file. Do not publish real vault files, passwords or a service's Docker secrets with an extension. Pinory supports references to secrets provisioned for the Linux or Docker deployment; the secret must be available in that deployment. A directory name from a different machine is not a portable credential.

```json
{
  "source": "provider",
  "provider": "local",
  "id": "local://docker/browser_password"
}
```

Only the trusted execution path should receive a resolved value for the authorized action. Do not pass it into a theme, UI tool, unrelated subprocess or waiting conversation. Revoke a grant when its purpose ends. A native unrestricted process has the OS user's privileges, so host-managed references are not a substitute for isolating untrusted code. See [permissions](security.md) and [Host API](extension-backends.md).
