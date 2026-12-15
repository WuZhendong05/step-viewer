import { cn } from "@/ui/utils";

export default function ToolbarShell({ className, children }) {
  return (
    <div
      className={cn(
        "cad-glass-surface pointer-events-auto flex min-h-0 flex-col overflow-hidden rounded-md border border-[var(--ui-float-border)] text-sidebar-foreground shadow-[var(--ui-shadow-float)]",
        className
      )}
    >
      {children}
    </div>
  );
}
