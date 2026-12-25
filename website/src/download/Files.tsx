import { ArrowDownToLine, ExternalLink } from "lucide-react";
import { downloadsFor, formatSize, OS_NAME, REPO_URL, type OS, type Release } from "@/lib/release";
import { cn } from "@/lib/utils";

/** What a release holds for one system. The first file is the one most people want. */
export function Files({ release, os }: { release: Release; os: OS }) {
  const files = downloadsFor(os, release.assets);
  return (
    <div className="text-[1.0625rem] leading-[1.55]">
      {files.length ? (
        <ul className="space-y-2">
          {files.map(({ label, asset }, i) => (
            <li key={asset.url}>
              <a
                href={asset.url}
                className={cn(
                  "group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 rounded-[4px] border-[1.5px] border-ink px-4 py-3 transition-colors sm:px-5",
                  i ? "hover:bg-ink hover:text-paper" : "bg-ink text-paper hover:bg-surface-3",
                )}
              >
                <ArrowDownToLine className="size-5 transition-transform group-hover:translate-y-0.5" aria-hidden />
                <span className="min-w-0">
                  <span className="stands block text-[1.125rem]">{label}</span>
                  <span className="block font-mono text-[13px] [overflow-wrap:anywhere] opacity-80">{asset.name}</span>
                </span>
                <span className="nums font-mono text-[14px]">{formatSize(asset.size)}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="max-w-[32rem] text-pretty">
          Version {release.version} has no file for {OS_NAME[os]}. You can{" "}
          <a href="#source" className="link">
            build it from source
          </a>
          .
        </p>
      )}
      <ul className="mt-3 flex flex-wrap gap-x-6">
        {[
          [release.url, "What is new"],
          [`${REPO_URL}/releases`, "All releases"],
        ].map(([to, name]) => (
          <li key={name}>
            <a href={to} className="link inline-flex h-11 items-center gap-1.5">
              {name} <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
