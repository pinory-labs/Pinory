import { trustedInterfaceTranslation, useInterfaceTranslation, useTrustedInterfaceTranslation } from "./interface-language.ts";
import type { UiText } from "./interface-catalogs.ts";

export type { InterfaceMessage, UiText } from "./interface-catalogs.ts";
export type InterfaceNotice = {
  key: Parameters<UiText>[0];
  args?: Parameters<UiText>[1];
  tone?: "error" | "success";
};
export const useUiText = useInterfaceTranslation;
export const useTrustedUiText = useTrustedInterfaceTranslation;
export const currentInterfaceText = trustedInterfaceTranslation;
