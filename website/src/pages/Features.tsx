import { ArrowLeft, ArrowRight, Download } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useParams } from "react-router";
import { EASE, Ident, Rail, cx, steelClass } from "../components/ui";
import { AREAS, NOT_YET, PROMISES, featureCount, type Feature, type FeatureArea } from "../lib/features";
import { NotFound } from "./NotFound";

const pad = (n: number) => String(n).padStart(2, "0");

/** Overview first, then one page per area, as tabs under the title. */
function PageTabs() {
  const tab = ({ isActive }: { isActive: boolean }) =>
    cx(
      "flex h-8 flex-none items-center gap-2 rounded-[4px] px-2.5 text-[13.5px] font-medium transition-colors sm:px-3.5",
      isActive ? "bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]" : "text-fg-3 hover:text-fg-2",
    );
  return (
    <nav aria-label="Features" className="mt-7 max-w-full overflow-x-auto">
      <div className="inline-flex rounded-md border border-line bg-rail p-0.5">
        <NavLink to="/features" end className={tab}>
          Overview
        </NavLink>
        {AREAS.map((a) => (
          <NavLink key={a.slug} to={`/features/${a.slug}`} className={tab}>
            <Ident color={a.color} className="h-3.5 max-sm:hidden" />
            {a.name}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

function Head({ title, lede }: { title: string; lede: ReactNode }) {
  return (
    <section className="px-[clamp(16px,3vw,32px)] pt-[clamp(48px,7vw,96px)] pb-[clamp(32px,4vw,48px)]">
      <h1 className="max-w-[18ch] font-display text-[clamp(2.6rem,5.4vw,4.4rem)] leading-none font-extrabold tracking-[-0.04em] text-balance">{title}</h1>
      <p className="mt-3.5 max-w-[62ch] text-base leading-[1.6] text-fg-2">{lede}</p>
      <PageTabs />
    </section>
  );
}

/** One line of a ledger: what it is, what it does, and what you'd see in the app. */
function Row({ f }: { f: Feature }) {
  return (
    <li className="grid gap-x-6 gap-y-1 px-4 py-3.5 not-first:border-t not-first:border-line md:grid-cols-[minmax(180px,0.8fr)_minmax(0,2fr)] xl:grid-cols-[minmax(200px,0.8fr)_minmax(0,2fr)_minmax(0,1fr)]">
      <h3 className="text-[15px] leading-[1.5] font-semibold text-fg">{f.name}</h3>
      <p className="max-w-[64ch] text-[15px] leading-[1.55] text-fg-2">{f.body}</p>
      {f.token && (
        <span className="font-mono text-[12.5px] leading-[1.6] [font-variant-ligatures:none] [overflow-wrap:anywhere] text-fg-3 md:col-start-2 xl:col-start-auto xl:pt-px xl:text-right">
          {f.token}
        </span>
      )}
    </li>
  );
}

/* ---------------- overview: the four areas on one rail ---------------- */

export function FeaturesOverview() {
  const reduce = useReducedMotion();
  useEffect(() => {
    document.title = "What Auxin does";
  }, []);
  const total = AREAS.reduce((n, a) => n + featureCount(a), 0);
  return (
    <>
      <Head
        title="What Auxin does"
        lede={`Four things, all on your own machine: run your services, test requests across them, trace where each request went, and map who calls whom. ${total} features in all, each on its page.`}
      />

      <section aria-label="Areas" className="px-[clamp(16px,3vw,32px)]">
        <Rail
          clips={["left-[12.5%] max-lg:hidden", "left-[37.5%] max-lg:hidden", "left-[62.5%] max-lg:hidden", "left-[87.5%] max-lg:hidden"]}
          draw={false}
          flush
        />
        <ol className="grid gap-px bg-line sm:grid-cols-2 lg:grid-cols-4">
          {AREAS.map((a, i) => (
            <li key={a.slug} className="flex flex-col bg-rail">
              {/* Each ticket prints down from the rail on arrival, left to right. */}
              <motion.header
                className="on-paper bg-paper px-3.5 pt-3 pb-3.5 text-ink"
                initial={reduce ? false : { clipPath: "inset(0 0 100% 0)" }}
                animate={{ clipPath: "inset(0 0 0% 0)" }}
                transition={{ duration: 0.6, delay: 0.15 + i * 0.1, ease: EASE }}
              >
                <div className="flex items-center gap-2">
                  <Ident color={a.color} />
                  <span className="font-mono text-xs font-semibold text-ink-2 tabular-nums">{pad(i + 1)}</span>
                  <span className="flex-1" />
                  <span className="font-mono text-xs text-ink-2">{featureCount(a)} features</span>
                </div>
                <h2 className="mt-2.5 text-[19px] leading-tight font-bold tracking-tight text-balance lg:min-h-[2.5em]">{a.title}</h2>
              </motion.header>
              <ul className="flex-1 px-3.5 py-2">
                {a.groups.map((g) => (
                  <li key={g.title} className="flex items-baseline gap-3 py-1.5 text-[14.5px] text-fg-2">
                    <span className="flex-1">{g.title}</span>
                    <span className="font-mono text-xs text-fg-3 tabular-nums">{g.items.length}</span>
                  </li>
                ))}
              </ul>
              <Link
                to={`/features/${a.slug}`}
                className="group flex items-center gap-1.5 border-t border-line px-3.5 py-3 text-[14px] font-semibold text-fg hover:bg-surface"
              >
                All of {a.name}
                <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section
        aria-label="Everywhere in Auxin"
        className="grid gap-[clamp(32px,5vw,64px)] px-[clamp(16px,3vw,32px)] pt-[clamp(64px,9vw,112px)] pb-[clamp(56px,8vw,112px)] lg:grid-cols-2"
      >
        <Ledger title="True everywhere" items={PROMISES} />
        <Ledger title="Not yet" items={NOT_YET} />
      </section>
    </>
  );
}

function Ledger({ title, items }: { title: string; items: Feature[] }) {
  return (
    <div>
      <h2 className="text-[clamp(1.35rem,2.2vw,1.65rem)] leading-tight font-bold tracking-[-0.02em]">{title}</h2>
      <ul className="mt-4 border-y border-line-strong">
        {items.map((f) => (
          <li key={f.name} className="border-line py-3.5 not-first:border-t">
            <h3 className="text-[15px] font-semibold">{f.name}</h3>
            <p className="mt-0.5 text-[15px] leading-[1.55] text-fg-2">
              {f.body}
              {f.token && <span className="ml-2 font-mono text-[12.5px] [font-variant-ligatures:none] text-fg-3">{f.token}</span>}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- one area: each group is a ticket hung from the rail ---------------- */

export function FeatureAreaPage() {
  const { slug } = useParams();
  const i = AREAS.findIndex((a) => a.slug === slug);
  const area = AREAS[i] as FeatureArea | undefined;
  useEffect(() => {
    if (area) document.title = `${area.name} · Auxin features`;
  }, [area]);
  if (!area) return <NotFound />;
  const prev = AREAS[i - 1];
  const next = AREAS[i + 1];

  return (
    <>
      <Head title={area.title} lede={area.lede} />

      <div className="grid gap-[clamp(28px,4vw,48px)] px-[clamp(16px,3vw,32px)]">
        {area.groups.map((g) => (
          <section key={g.title} aria-labelledby={`${slug}-${g.title}`}>
            <div className="rail-bar" />
            <header className="on-paper flex min-h-11 items-center gap-2.5 bg-paper px-4 text-ink">
              <Ident color={area.color} />
              <h2 id={`${slug}-${g.title}`} className="flex-1 text-[17px] leading-tight font-bold tracking-tight">
                {g.title}
              </h2>
              <span className="font-mono text-xs text-ink-2 tabular-nums">{pad(g.items.length)}</span>
            </header>
            <ul className="border-x border-b border-line bg-rail">
              {g.items.map((f) => (
                <Row key={f.name} f={f} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <nav
        aria-label="More features"
        className="flex flex-wrap items-center gap-2 px-[clamp(16px,3vw,32px)] pt-[clamp(40px,6vw,72px)] pb-[clamp(56px,8vw,112px)]"
      >
        {prev ? (
          <Link to={`/features/${prev.slug}`} className={steelClass("default")}>
            <ArrowLeft /> {prev.name}
          </Link>
        ) : (
          <Link to="/features" className={steelClass("default")}>
            <ArrowLeft /> Overview
          </Link>
        )}
        {next && (
          <Link to={`/features/${next.slug}`} className={steelClass("default")}>
            {next.name} <ArrowRight />
          </Link>
        )}
        <span className="flex-1" />
        <Link to="/download" className={steelClass("primary")}>
          <Download /> Get Auxin
        </Link>
      </nav>
    </>
  );
}
