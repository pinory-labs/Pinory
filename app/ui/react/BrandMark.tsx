import { useInterfaceLanguage } from "../app/interface-language";
import { createContext,useContext } from "react";
import type { ManagedBrand } from "./managed-brand";
export const ManagedBrandContext=createContext<ManagedBrand|undefined>(undefined);

export function useBrandName() {
  const language = useInterfaceLanguage();
  const brand=useContext(ManagedBrandContext);
  if(brand)return {primary:brand.name,secondary:undefined,combined:brand.name};
  const primary = "Pinory";
  const secondary = language.split("-")[0].toLowerCase() === "en" ? undefined : "元栖";
  return { primary, secondary, combined: secondary ? `${primary}｜${secondary}` : primary };
}

export function BrandMark({ className, size = 32 }: { className?: string; size?: number }) {
  const brand=useContext(ManagedBrandContext);
  return <img className={className} src={brand?.logo||"/icons/pinory.svg"} width={size} height={size}
    alt="" aria-hidden="true" draggable={false} />;
}
