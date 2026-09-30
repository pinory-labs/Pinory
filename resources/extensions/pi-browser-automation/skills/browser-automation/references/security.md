# Browser Automation Security

- Ask for confirmation before creating or deleting a browser identity.
- Ask before login, form submission, upload, delete, publish, purchase, or payment actions.
- Never place passwords, cookies, tokens, or authenticated proxy URLs in account records or workflows. Store repeat-use login values in a trusted Secret Provider and keep only the exact SecretRef in workflow parameters.
- Strongly prefer provider-backed or environment-referenced sensitive input. Provider-backed input requires `sensitive=true`, `confirm=true`, a manifest permission for `browser_type`, PiAgentUI Broker approval, and a single short-lived lease. The browser plugin may allow the action for a Provider scope, so the user does not need to configure a fixed credential in advance; the supplied SecretRef is still checked per request. Do not expose a tool that reads or returns the secret value.
- If the user explicitly insists on a literal sensitive value, require `allowPlaintext=true` and `confirm=true` for direct input, or `allowPlaintextSensitive=true` and `confirmSensitive=true` for a runtime workflow parameter. Warn that plugin persistence is redacted but the chat/MCP request path receives the literal.
- Reuse a fixed authenticated Profile before requesting a credential. Resolve a login SecretRef only after confirming that the current page is the expected login form; release the lease after the one input action.
- PiAgentUI combines local vault unlocking and credential approval in one dialog. Task approval covers username and secret for the same exact reference, action, runtime, and target HTTP(S) origin; it does not authorize another website or another task. The browser reads the active document/iframe origin and rechecks it before and during input. Each action still uses a fresh single-use nonce and short-lived lease. Workflow scopes close on completion, failure, cancellation, or handoff, and resumed runs require fresh approval. Host task metadata stays outside model arguments. Credential storage is general-purpose; the website boundary is specific to browser input.
- Authenticated HTTP(S) proxy URLs may exist only in an uppercase environment variable named by `proxyRef`. The runtime exposes only an ephemeral `127.0.0.1` gateway URL to Chrome and fails closed when the reference is missing or invalid.
- `proxyServer` is credential-free. Authenticated SOCKS proxies are not supported by the local gateway.
- Proxied launches disable QUIC and non-proxied WebRTC UDP, but this is not proof against DNS, WebRTC, IP, TLS, HTTP/2, or provider-specific leaks. Test the intended stable provider with a disposable Profile before attaching it to a real account.
- Use one fixed Profile, fingerprint seed, and stable proxy for each logged-in account.
- Empty or omitted `allowedDomains` means unrestricted. Sensitive accounts require a non-empty exact-host allowlist; subdomains are included, and wildcards, URLs, ports, or top-level suffixes are invalid.
- Keep target domains within the user's authorized scope.
- Treat screenshots, HAR files, recordings, and browser profiles as sensitive data.

## Detection Testing

- Never run fingerprint, bot-detection, API-hook, request-replay, or multi-backend comparison experiments in a real authenticated account Profile by default.
- Merely loading an authenticated page can trigger device binding, risk scoring, forced verification, rate limits, or account suspension. Read-only navigation is not risk-free.
- Use public detection sites, logged-out public pages, offline script analysis, or a dedicated disposable test account first.
- Do not copy production cookies or tokens into a test Profile.
- For an authenticated site that has no safe public path, prefer user-driven browsing in the account's existing stable Profile with passive network/script recording only. Do not inject hooks, change the fingerprint, replay requests, or switch browser backends.
- Any experiment against an authenticated account requires the user to name the account and explicitly confirm the exact site, Profile, browser backend, and test actions after being warned about lockout or suspension risk.
- Stop immediately on CAPTCHA, device verification, login challenge, unusual security notice, rate limit, or session invalidation. Do not retry automatically.
