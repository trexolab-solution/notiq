import { useEffect, type ReactNode } from "react";
import { useSiteIcons } from "../../lib/siteIcons";

/**
 * Letter avatar: the first letter (or digit) of a name in a rounded, softly tinted tile. Used for
 * vault entries and sites. With `site` and "Site icons" turned on, a picture the app already holds is shown
 * instead; drawing an avatar never contacts a site. The tint is picked from the name, so the same entry or
 * site always gets the same colour, and only theme tokens are used, so every theme is covered.
 */

const TONES = ["primary", "accent", "success", "warning"] as const;
export type AvatarTone = (typeof TONES)[number];

/** `https://www.example.com/x` → "E"; "  42 Bank" → "4"; nothing usable → "?". */
export function initialOf(name: string): string {
  const s = name.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^www\./i, "");
  const m = s.match(/[\p{L}\p{N}]/u);
  return m ? m[0].toLocaleUpperCase() : "?";
}

/** Stable tint for a name (case-insensitive), so a row keeps its colour across windows and sessions. */
export function avatarTone(name: string): AvatarTone {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TONES[h % TONES.length];
}

export function Avatar({ name, site, size = 28, badge, className = "" }: {
  name: string;
  /** The website's host, to show its icon when there is one. */
  site?: string;
  /** Edge length in px. */
  size?: number;
  /** Small icon in the bottom-right corner, e.g. what kind of entry this is. */
  badge?: ReactNode;
  className?: string;
}) {
  const picture = useSiteIcons((s) => (site ? s.icons[site] : undefined));
  useEffect(() => { if (site) void useSiteIcons.getState().load(false); }, [site]);
  return (
    <span aria-hidden className={`nq-avatar nq-avatar--${avatarTone(name)} ${className}`}
          style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}>
      {picture ? <img src={picture} alt="" className="nq-avatar-picture" /> : initialOf(name)}
      {badge && <span className="nq-avatar-badge">{badge}</span>}
    </span>
  );
}
