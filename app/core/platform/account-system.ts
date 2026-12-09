import { controlPlane } from "../control-plane/index.ts";
import type { AccountConnectionMode, AccountSystemStatus } from "../../shared/platform-services.ts";
import { serviceAccounts } from "./index.ts";
import { hostConnection } from "./hosts.ts";
import { activePersonalIssuer, installation } from './installation.ts';

/** Single configuration entry. Identity binding and host takeover remain separate domain operations. */
export class AccountSystemConnection {
  private pending?: string;
  private starting = false;
  summary(): Omit<AccountSystemStatus, "canManageBinding"> {
    const host = hostConnection().summary();
    const binding = controlPlane().identity.binding();
    return {
      mode: host ? "managed" : "personal",
      ...(!host && { defaultAddress: installation.accountUrl }),
      connection: host && { issuer: host.issuer, name: host.name },
      binding: binding && { issuer: binding.issuer, name: binding.name, active: !!activePersonalIssuer(binding) },
      accounts: serviceAccounts().list(),
    };
  }
  async begin(input: {
    mode: AccountConnectionMode;
    checkAccess: () => void;
    address?: string;
    baseUrl: string;
    name: string;
  }) {
    if (input.address !== undefined && !installation.commercial) throw new Error("Custom account addresses require commercial settings");
    const address = input.address ?? installation.accountUrl;
    if (controlPlane().identity.managed)
      throw new Error("请在所属账号系统管理此宿主");
    if (this.starting) throw new Error("正在连接账号系统，请稍后");
    if (this.pending) {
      const state = this.state(this.pending);
      if (state.state === "pending")
        throw new Error("已有连接正在等待确认，请先完成或取消");
    }
    this.starting = true;
    try {
      const result =
        input.mode === "managed"
          ? await hostConnection().beginEnrollment(
              address,
              input.baseUrl,
              input.name,
              input.checkAccess,
            )
          : await serviceAccounts().begin(address, input.checkAccess);
      this.pending = input.mode + "." + result.id;
      return { ...result, id: this.pending };
    } finally {
      this.starting = false;
    }
  }
  state(id: string) {
    const { mode, key } = this.parse(id);
    return mode === "managed"
      ? hostConnection().enrollment(key)
      : serviceAccounts().connection(key);
  }
  cancel(id: string) {
    const { mode, key } = this.parse(id);
    if (mode === "managed") hostConnection().cancel(key);
    else serviceAccounts().cancel(key);
  }
  private parse(id: string) {
    const match = /^(personal|managed)\.([\w-]+)$/.exec(id);
    if (!match) throw new Error("连接身份无效");
    return { mode: match[1] as AccountConnectionMode, key: match[2]! };
  }
}
export const accountSystemConnection = new AccountSystemConnection();
