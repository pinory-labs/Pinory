import { useInterfaceLanguage } from "../app/interface-language";

export function useBrandName() {
  const language = useInterfaceLanguage();
  const primary = "Pinory";
  const secondary = language.split("-")[0].toLowerCase() === "en" ? undefined : "元栖";
  return { primary, secondary, combined: secondary ? `${primary}｜${secondary}` : primary };
}

export function BrandMark({ className, size = 32 }: { className?: string; size?: number }) {
  return <img className={className} src="/icons/pinory.svg" width={size} height={size}
    alt="" aria-hidden="true" draggable={false} />;
}
