import { useEffect } from "react";
import { applyTheme } from "../../lib/themes";
import { SudoApproval } from "./SudoApproval";
import { sudoPrompt, sudoPromptFit } from "../../lib/sudo";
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
  // The window is made as tall as the question, so nothing is left empty between it and the answer.
  useEffect(() => {
    let last = 0;
    const fit = () => {
      const panel = document.querySelector<HTMLElement>(".dlg-panel");
      const body = panel?.querySelector<HTMLElement>("[data-dialog-body]");
      const content = body?.firstElementChild as HTMLElement | null | undefined;
      if (!panel || !body || !content) return;
      const pad = getComputedStyle(body);
      const height = panel.offsetHeight - body.offsetHeight + content.offsetHeight
        + (parseFloat(pad.paddingTop) || 0) + (parseFloat(pad.paddingBottom) || 0);
      if (Math.abs(height - last) < 2) return;
      last = height;
      void sudoPromptFit(height).catch(() => {});
    };
    const watch = new MutationObserver(fit);
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    window.addEventListener("resize", fit);
    fit();
    return () => { watch.disconnect(); window.removeEventListener("resize", fit); };
  }, []);
  return <SudoApproval onAsking={(asking) => void sudoPrompt(asking ? "show" : "hide").catch(() => {})}
                       onListening={() => void sudoPrompt("ready").catch(() => {})} />;
}
