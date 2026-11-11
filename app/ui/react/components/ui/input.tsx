import type { InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Input({ className, type, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input type={type} className={cn("field flex h-10 w-full rounded-md border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-sm text-[var(--ui-text)] outline-none placeholder:text-[var(--ui-text-muted)] focus-visible:border-[var(--ui-accent)] focus-visible:ring-2 focus-visible:ring-[var(--ui-accent-soft)] disabled:cursor-not-allowed disabled:opacity-50", className)} {...props} />;
}
