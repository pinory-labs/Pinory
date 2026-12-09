import { z } from "zod";

export const credentialActionName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const credentialActionOperation = "credential_action_https_get";
const publicResult = z.strictObject({
  field: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/),
  values: z.array(z.string().min(1).max(64).regex(/^[\p{L}\p{N}_ .-]+$/u)).min(1).max(16),
});

export const credentialActionDefinition = z.strictObject({
  name: credentialActionName,
  url: z.string().max(2048).transform((input, context) => {
    try {
      const url = new URL(input);
      if (url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash && !url.search &&
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(url.hostname))
        return url.href;
    } catch { /* Report a single validation message. */ }
    context.addIssue({ code: "custom", message: "请填写不含账号、参数或片段的公网 HTTPS 地址" });
    return z.NEVER;
  }),
  publicResult: publicResult.optional(),
});
export type CredentialActionDefinition = z.infer<typeof credentialActionDefinition>;
