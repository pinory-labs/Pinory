import { currentInterfaceLanguage, useInterfaceLanguage } from "./interface-language.ts";
import { interfaceText, type UiText } from "./interface-catalogs.ts";

export type { InterfaceMessage, UiText } from "./interface-catalogs.ts";
export type InterfaceNotice = {
  key: Parameters<UiText>[0];
  args?: Parameters<UiText>[1];
  tone?: "error" | "success";
};
export const useUiText = (): UiText => interfaceText(useInterfaceLanguage());
export const currentInterfaceText = (): UiText => interfaceText(currentInterfaceLanguage());
