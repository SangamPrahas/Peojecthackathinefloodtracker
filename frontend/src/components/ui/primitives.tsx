import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function Card({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-xl border border-slate-800/90 bg-slate-900/75 backdrop-blur-sm transition-colors duration-150",
        "light:bg-white light:border-slate-200 light:text-slate-900",
        className
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger" | "ghost" | "success";
  size?: "sm" | "md" | "lg";
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  ...rest
}: ButtonProps) {
  const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
    primary: "bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold",
    secondary:
      "bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700",
    success: "bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold",
    danger: "bg-rose-600 hover:bg-rose-500 text-white font-semibold",
    ghost: "bg-transparent hover:bg-slate-800/70 text-slate-300",
  };
  const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
    sm: "px-2.5 py-1 text-xs rounded-lg",
    md: "px-3.5 py-2 text-xs sm:text-sm rounded-xl",
    lg: "px-4 py-3 text-sm rounded-xl",
  };
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-1.5 transition duration-150 disabled:opacity-45 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-400",
        variants[variant],
        sizes[size],
        className
      )}
      {...rest}
    />
  );
}

export function SourceBadge({ source }: { source?: string }) {
  const s = source ?? "user_reported";
  const cls =
    s === "verified"
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
      : s === "simulated"
      ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
      : s === "external"
      ? "bg-violet-500/15 text-violet-300 border-violet-500/35"
      : s === "manual"
      ? "bg-orange-500/15 text-orange-300 border-orange-500/35"
      : "bg-sky-500/15 text-sky-300 border-sky-500/35";
  return (
    <span
      className={cn(
        "px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase tracking-wide",
        cls
      )}
    >
      {s.replace("_", "-")}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-lg bg-slate-800/70",
        className
      )}
    />
  );
}

export function EmptyState({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center">
      <div className="text-sm font-medium text-slate-300">{title}</div>
      {description && (
        <div className="text-xs text-slate-500 mt-1">{description}</div>
      )}
    </div>
  );
}
