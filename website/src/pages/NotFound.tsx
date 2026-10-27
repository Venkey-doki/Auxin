import { Link } from "react-router";
import { Stamp, steelClass } from "../components/ui";

export function NotFound() {
  return (
    <section className="grid min-h-[60svh] place-items-center px-6 py-24 text-center">
      <div>
        <Stamp state="crashed" onSteel large>
          Exit 404
        </Stamp>
        <h1 className="mt-5 text-3xl font-bold tracking-tight">This page isn't on the rail.</h1>
        <p className="mt-2 text-fg-2">The link may be old, or the page moved.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Link to="/" className={steelClass("primary")}>
            Home
          </Link>
          <Link to="/guide" className={steelClass()}>
            Guide
          </Link>
        </div>
      </div>
    </section>
  );
}
