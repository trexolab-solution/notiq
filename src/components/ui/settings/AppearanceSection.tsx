import React from "react";
import { Check, Moon, Sun } from "lucide-react";
import { useAppStore } from "../../../store";
import { THEMES } from "../../../lib/themes";
import { SettingRow } from "../SettingRow";
import { SettingsGroup } from "../SettingsGroup";
import { APPEARANCE_INDEX, indexProps } from "./sectionIndexes";
import type { ThemeId } from "../../../types";
import type { SettingMeta } from "../../../lib/settingsIndex";

const m = indexProps(APPEARANCE_INDEX);
const DEFAULT_THEME: ThemeId = "dark";
const SIGNATURE: ThemeId[] = ["midnight", "ivory"];
const THEME_IDS = [...SIGNATURE, ...Object.values(THEMES).map(t => t.id).filter(id => !SIGNATURE.includes(id))];

function ThemePreview({ id }: { id: ThemeId }) {
  const c = THEMES[id].colors;
  return (
    <svg className="settings-theme-preview" viewBox="0 0 240 82" aria-hidden="true">
      <rect width="240" height="82" fill={c.editorBg} />
      <path d="M0 0H240V14H58V82H0Z" fill={c.bgSecondary} />
      <path d="M0 14H240M58 14V82" stroke={c.border} />
      <path d="M7 7h3m5 0h3m5 0h3" stroke={c.textMuted} strokeWidth="3" strokeLinecap="round" />
      <path d="M58 13H108" stroke={c.primary} strokeWidth="2" />
      <rect x="5" y="22" width="48" height="11" rx="3" fill={c.primary} opacity=".16" />
      <g fill="none" strokeWidth="3" strokeLinecap="round">
        <path d="M11 27.5h27" stroke={c.primary} />
        <path d="M11 41h34M11 54h22M11 67h28" stroke={c.textMuted} opacity=".65" />
        <path d="M73 28h66" stroke={c.editorText} strokeWidth="5" />
        <path d="M73 42h82m8 0h44M73 51h105" stroke={c.textMuted} />
        <path d="M73 66h12" stroke={c.primary} />
        <path d="M93 66h51" stroke={c.accent} />
      </g>
    </svg>
  );
}

export const AppearanceSection = React.memo(function AppearanceSection() {
  const themeId  = useAppStore((s) => s.themeId);
  const setTheme = useAppStore((s) => s.setTheme);

  // Radio-group keyboard model: arrows move the selection, only the checked card is in the tab order.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = THEME_IDS.indexOf(themeId);
    const next = THEME_IDS[(i + step + THEME_IDS.length) % THEME_IDS.length];
    setTheme(next);
    (e.currentTarget.querySelector(`[data-theme-id="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <div className="settings-section-body">
      <SettingsGroup id="appearance.theme">
        <SettingRow
          {...m("appearance.theme.color-theme")}
          layout="stacked"
          modified={themeId !== DEFAULT_THEME}
          onReset={() => setTheme(DEFAULT_THEME)}
        >
          <div className="settings-theme-grid" role="radiogroup" aria-label="Color theme" onKeyDown={onKeyDown}>
            {THEME_IDS.map((id) => {
              const t = THEMES[id];
              const active = themeId === id;
              const signature = SIGNATURE.includes(id);
              const ModeIcon = t.mode === "dark" ? Moon : Sun;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  data-theme-id={id}
                  onClick={() => setTheme(id)}
                  className={signature ? "settings-theme-card is-signature" : "settings-theme-card"}
                >
                  {signature && <ThemePreview id={id} />}
                  {signature ? <ModeIcon size={15} aria-hidden /> : <span className="settings-theme-swatches" aria-hidden>
                    {[t.colors.bg, t.colors.primary, t.colors.accent].map((c, i) => (
                      <span key={i} className="settings-theme-swatch" style={{ background: c }} />
                    ))}
                  </span>}
                  <span className="settings-theme-name">{t.label}</span>
                  {active && <Check size={14} strokeWidth={2.5} className="settings-theme-check" aria-hidden />}
                </button>
              );
            })}
          </div>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
});

/** Every searchable setting this section renders (see lib/settingsIndex.ts). */
export const SETTINGS_INDEX: SettingMeta[] = APPEARANCE_INDEX;
