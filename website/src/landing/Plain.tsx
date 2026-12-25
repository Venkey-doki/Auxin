import type { ReactNode } from "react";
import { Link } from "react-router";

const more = (to: string, text: string) => (
  <Link to={to} className="link whitespace-nowrap">
    {text}
  </Link>
);

/** Quiet land: what stays with the reader, and what the app cannot do. The second list follows NOT_YET in lib/features.ts. */
export function Plain() {
  return (
    <section aria-labelledby="yours-title" className="pt-28 pr-5 pl-[2.9rem] sm:pl-20 wide:pt-22 wide:pr-0 wide:pl-0">
      {/* This land begins above its heading, so that the shore has come in from the land before it when the text starts. */}
      <div data-land="right" className="land relative wide:mr-[5vw] wide:ml-[19vw] wide:pt-22">
        <h2 id="yours-title" className="display text-[clamp(2.4rem,5.4vw,5rem)]">
          It all stays yours
        </h2>
        <div className="mt-12 grid gap-x-20 gap-y-16 wide:mt-20 wide:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Sentences large>
            <p>There is no account and no cloud. Auxin makes no network calls of its own.</p>
            <p>Flows, environments and the map are files in the folder you open. Keep that folder in git, and you review and commit them like code.</p>
            <p>Secrets sit in files of their own. Auxin adds those to .gitignore and hides the values in every run it saves.</p>
            <p>Your services need no changes. Those that use OpenTelemetry show more. {more("/docs/files", "Every file Auxin writes")}</p>
          </Sentences>
          <div>
            <h3 className="stands text-[1.25rem]">What it doesn't do yet</h3>
            <Sentences>
              <p>Flows send HTTP only. They have no steps for queues, databases or gRPC.</p>
              <p>Traces come in over HTTP, not gRPC. Services in containers aren't pointed at Auxin for you.</p>
              <p>The app has to be open, so none of this runs on a server or in CI.</p>
              <p>It isn't signed, and it doesn't update itself. {more("/docs/limits", "All the limits")}</p>
            </Sentences>
          </div>
        </div>
      </div>
    </section>
  );
}

function Sentences({ large = false, children }: { large?: boolean; children: ReactNode }) {
  return (
    <div
      className={
        large
          ? "max-w-[36rem] space-y-5 text-pretty text-[1.3125rem] leading-[1.42]"
          : "mt-4 max-w-[30rem] space-y-4 text-pretty text-[1.0625rem] leading-normal"
      }
    >
      {children}
    </div>
  );
}
