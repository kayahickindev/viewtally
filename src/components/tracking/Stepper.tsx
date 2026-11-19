import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export const COLLECTION_STEPS = ["Name Collection", "Set Hashtags", "Add Content"] as const;

/**
 * The collection wizard's stepper: numbered circles, the
 * active one filled purple, done ones checked. Labels are not clickable.
 */
export function Stepper({ steps, current }: { steps: readonly string[]; current: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label="Progress">
      {steps.map((label, i) => {
        const state = i < current ? "done" : i === current ? "active" : "todo";
        return (
          <li
            key={label}
            className="flex items-center gap-2"
            aria-current={state === "active" ? "step" : undefined}
            data-state={state}
          >
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
                state === "active" && "border-primary bg-primary text-primary-foreground",
                state === "done" && "border-primary text-primary",
                state === "todo" && "border-border text-muted-foreground",
              )}
            >
              {state === "done" ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span
              className={cn(
                "text-sm",
                state === "todo" ? "text-muted-foreground" : "font-medium text-foreground",
              )}
            >
              {label}
            </span>
            {i < steps.length - 1 && <span className="mx-1 h-px w-8 bg-border" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}
