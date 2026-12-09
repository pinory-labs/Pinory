import type { ThinkingLevelId } from "./types";
import type { InterfaceMessage } from "./interface-catalogs";

export const thinkingLevels: ReadonlyArray<{ id: ThinkingLevelId; labelKey: InterfaceMessage }> = [
  { id: "off", labelKey: "thinkingOff" },
  { id: "minimal", labelKey: "thinkingMinimal" },
  { id: "low", labelKey: "thinkingLow" },
  { id: "medium", labelKey: "thinkingMedium" },
  { id: "high", labelKey: "thinkingHigh" },
  { id: "xhigh", labelKey: "thinkingVeryHigh" },
  { id: "max", labelKey: "thinkingMaximum" }
];
