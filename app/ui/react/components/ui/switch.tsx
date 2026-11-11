import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

type SwitchProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
};

export function Switch({ checked = false, onCheckedChange, className, ...props }: SwitchProps) {
  return <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange?.(!checked)} className={cn("relative inline-flex h-[22px] w-10 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50", checked ? "bg-[#285fc7]" : "bg-[#c6d0d9]", className)} {...props}>
    <span aria-hidden="true" className={cn("pointer-events-none absolute top-[3px] size-4 rounded-full bg-white shadow-sm transition-transform", checked ? "translate-x-[21px]" : "translate-x-[3px]")} />
  </button>;
}
