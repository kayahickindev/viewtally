import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, Home, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LANDING_PATH } from "@/lib/tracking/url-state";
import { cn } from "@/lib/utils";

/**
 * The one 404 page, with Go Back and Go Home: inside the app shell for an
 * unknown tracking path, and on its own page for any other unknown path.
 */
export function NotFoundPage({ fullScreen = false }: { fullScreen?: boolean }) {
  const router = useRouter();
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center bg-background px-6 text-center",
        fullScreen ? "min-h-screen" : "h-full min-h-[60vh]",
      )}
      data-testid="not-found"
    >
      <div className="relative flex items-center justify-center" aria-hidden>
        <span className="select-none text-[128px] font-bold leading-none text-border">404</span>
        <span className="absolute flex h-32 w-32 items-center justify-center rounded-full bg-primary/10 text-primary dark:bg-primary/20">
          <Search className="h-12 w-12" />
        </span>
      </div>
      <h1 className="mt-6 text-4xl font-bold text-slate-900 dark:text-slate-50">No Page Here</h1>
      <p className="mt-4 max-w-md text-balance text-lg leading-relaxed text-slate-600 dark:text-slate-400">
        This link may be old or mistyped. Go back, or head home to your Overview.
      </p>
      <div className="mt-8 flex gap-3">
        <Button variant="solid" onClick={() => router.history.back()}>
          <ArrowLeft />
          Go Back
        </Button>
        <Button variant="solid" asChild>
          <Link to={LANDING_PATH}>
            <Home />
            Go Home
          </Link>
        </Button>
      </div>
    </div>
  );
}
