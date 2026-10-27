/**
 * What there is to download, read live from GitHub Releases, so the site never
 * needs a rebuild for a release and never links to a file that doesn't exist.
 */
import { useEffect, useState } from "react";

export const REPO = "Venkey-doki/Auxin";
export const REPO_URL = `https://github.com/${REPO}`;

export type OS = "mac" | "windows" | "linux";
export const OS_NAME: Record<OS, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

export interface Asset {
  name: string;
  url: string;
  size: number;
}
export interface Release {
  version: string;
  url: string;
  assets: Asset[];
}
/** `undefined` while loading, `null` when nothing has been released (or GitHub can't be reached). */
export type ReleaseState = Release | null | undefined;

export function detectOS(): OS | null {
  const ua = navigator.userAgent;
  if (/Mac/.test(ua) && !/iPhone|iPad/.test(ua)) return "mac";
  if (/Windows/.test(ua)) return "windows";
  if (/Linux|X11/.test(ua) && !/Android/.test(ua)) return "linux";
  return null;
}

const CACHE = "auxin.release";
let inflight: Promise<Release | null> | undefined;

export function latestRelease(): Promise<Release | null> {
  try {
    const cached = sessionStorage.getItem(CACHE);
    if (cached) return Promise.resolve(JSON.parse(cached) as Release | null);
  } catch {
    /* storage unavailable: fetch instead */
  }
  // The list (not /releases/latest) answers 200 with [] before the first release, so no 404 in the console.
  inflight ??= fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, { headers: { Accept: "application/vnd.github+json" } })
    .then(async (r) => {
      if (!r.ok) return null;
      type GhRelease = {
        draft: boolean;
        prerelease: boolean;
        tag_name?: string;
        html_url: string;
        assets?: { name: string; browser_download_url: string; size: number }[];
      };
      const d = ((await r.json()) as GhRelease[]).find((x) => !x.draft && !x.prerelease);
      if (!d) return null;
      return {
        version: String(d.tag_name ?? "").replace(/^v/, ""),
        url: d.html_url,
        assets: (d.assets ?? []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
      } satisfies Release;
    })
    .catch(() => null)
    .then((rel) => {
      try {
        sessionStorage.setItem(CACHE, JSON.stringify(rel));
      } catch {
        /* fine without a cache */
      }
      return rel;
    });
  return inflight;
}

export function useRelease(): ReleaseState {
  const [rel, setRel] = useState<ReleaseState>(undefined);
  useEffect(() => {
    let live = true;
    void latestRelease().then((r) => live && setRel(r));
    return () => {
      live = false;
    };
  }, []);
  return rel;
}

export interface Download {
  label: string;
  asset: Asset;
}

/** The files for one OS, the recommended one first. */
export function downloadsFor(os: OS, assets: Asset[]): Download[] {
  const has = (re: RegExp) => assets.filter((a) => re.test(a.name));
  if (os === "mac") {
    const dmg = has(/\.dmg$/i);
    const universal = dmg.find((a) => /universal/i.test(a.name));
    const arm = dmg.find((a) => /aarch64|arm64/i.test(a.name));
    const intel = dmg.find((a) => /x64|x86_64|intel/i.test(a.name));
    return [
      ...(universal ? [{ label: "Universal", asset: universal }] : []),
      ...(arm ? [{ label: "Apple Silicon", asset: arm }] : []),
      ...(intel ? [{ label: "Intel", asset: intel }] : []),
      ...dmg.filter((a) => ![universal, arm, intel].includes(a)).map((asset) => ({ label: "Disk image", asset })),
    ];
  }
  if (os === "windows")
    return [...has(/\.exe$/i).map((asset) => ({ label: "Installer (.exe)", asset })), ...has(/\.msi$/i).map((asset) => ({ label: "Installer (.msi)", asset }))];
  return [
    ...has(/\.AppImage$/).map((asset) => ({ label: "AppImage", asset })),
    ...has(/\.deb$/).map((asset) => ({ label: "Debian, Ubuntu (.deb)", asset })),
    ...has(/\.rpm$/).map((asset) => ({ label: "Fedora, RHEL (.rpm)", asset })),
  ];
}

export function formatSize(bytes: number): string {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} KB`;
}

export const SOURCE_COMMANDS = ["git clone https://github.com/Venkey-doki/Auxin.git", "cd Auxin && npm install", "npm run tauri build"];
