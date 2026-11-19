import { Toaster as Sonner } from "sonner";
import { CircleAlert } from "lucide-react";
import { useTheme } from "@/lib/theme";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * The toasts: bottom right, white, 8px radius, the lg shadow, a dark
 * icon and an outlined action; errors get a red-200 frame and a red Retry.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme();
  return (
    <Sonner
      className="toaster group"
      position="bottom-right"
      icons={{ error: <CircleAlert className="h-4 w-4" /> }}
      theme={theme}
      toastOptions={{
        classNames: {
          // Important flags beat sonner's own stylesheet; errors restyle their
          // action through sonner's data attributes.
          toast: [
            "!items-start !gap-3 !rounded-lg !border !border-border !bg-background !p-4 !text-foreground !shadow-lg",
            "data-[type=error]:!border-red-200 dark:data-[type=error]:!border-red-900",
            "data-[type=error]:[&_[data-button]]:!border-red-200 data-[type=error]:[&_[data-button]]:!text-red-700",
            "dark:data-[type=error]:[&_[data-button]]:!border-red-900 dark:data-[type=error]:[&_[data-button]]:!text-red-400",
          ].join(" "),
          title: "!text-sm !font-semibold",
          description: "!text-xs !text-muted-foreground",
          icon: "!mt-0.5 !text-foreground",
          actionButton:
            "!h-8 !rounded-md !border !border-border !bg-background !px-3 !text-sm !font-medium !text-foreground",
          cancelButton: "!bg-muted !text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
