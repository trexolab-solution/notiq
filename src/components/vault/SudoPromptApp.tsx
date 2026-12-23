import { useEffect } from "react";
import { applyTheme } from "../../lib/themes";
import { SudoApproval } from "./SudoApproval";
import { sudoPrompt } from "../../lib/sudo";
import { listen } from "@tauri-apps/api/event";
import "./sudoPrompt.css";

type ThemeId = Parameters<typeof applyTheme>[0];
const saved = () => applyTheme((localStorage.getItem("pref:theme") || "dark") as ThemeId);

/** The whole of the small approval window: the same question as in the main window, filling it. */
export default function SudoPromptApp() {
  useEffect(() => {
    document.documentElement.classList.add("sudo-window");
    saved();
    const off = listen<{ themeId: string }>("theme-changed", (e) => applyTheme(e.payload.themeId as ThemeId));
    return () => { void off.then((un) => un()); };
  }, []);
  return <SudoApproval onAsking={(asking) => void sudoPrompt(asking ? "show" : "hide").catch(() => {})}
                       onListening={() => void sudoPrompt("ready").catch(() => {})} />;
}
