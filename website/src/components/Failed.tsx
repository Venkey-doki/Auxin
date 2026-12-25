import { useEffect } from "react";
import { useRouteError } from "react-router";
import { Button } from "@/components/ui/button";
import { REPO_URL } from "@/lib/release";

/** A page that could not be loaded or shown: most often the site was updated while it was open, or the connection is gone. */
export function Failed() {
  const error = useRouteError();
  useEffect(() => console.error(error), [error]);
  return (
    <main className="land flex min-h-svh flex-col items-start justify-center bg-paper px-5 md:px-[5vw]">
      <h1 className="display text-[clamp(2.5rem,5vw,4.25rem)]">This page didn't load</h1>
      <p className="mt-6 max-w-[34rem] text-[1.0625rem] leading-normal">
        Check your connection and load it again. If it still fails,{" "}
        <a className="link" href={`${REPO_URL}/issues`}>
          open an issue on GitHub
        </a>
        .
      </p>
      <Button onClick={() => location.reload()} className="stands mt-7 h-12 rounded-[4px] bg-ink px-5 text-[1rem] text-paper hover:bg-surface-3">
        Load it again
      </Button>
    </main>
  );
}
