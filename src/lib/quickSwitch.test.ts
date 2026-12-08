// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { isSwitcherKey, matchItems, switchItems } from "./quickSwitch";

const items = switchItems([
  { rel: "Servers/Prod web.nqv", ext: "ssh" }, { rel: "Notes/Web ideas.nqv", ext: "md" }, { rel: "Logins/GitHub.nqv", ext: "login" },
  { rel: "Logins", ext: "", dir: true }, { rel: "Old web.nqv", ext: "md", trashed_at: 1 }, { rel: "Cobweb.nqv", ext: "md" },
]);

describe("quick switcher", () => {
  it("lists entries with their folder, without folders or the bin", () => {
    expect(items.map((i) => [i.name, i.folder])).toEqual([["Prod web", "Servers"], ["Web ideas", "Notes"], ["GitHub", "Logins"], ["Cobweb", ""]]);
  });

  it("ranks names starting with the query, then words, then anything containing it", () => {
    expect(matchItems(items, "web").map((i) => i.name)).toEqual(["Web ideas", "Prod web", "Cobweb"]);
    expect(matchItems(items, "logins/").map((i) => i.name)).toEqual(["GitHub"]);
    expect(matchItems(items, "  ")).toEqual([]);
    expect(matchItems(items, "web", 1)).toHaveLength(1);
  });

  it("takes Ctrl+K except in the editor and the terminal", () => {
    const ed = document.createElement("div"); ed.className = "monaco-editor"; const inEd = document.createElement("textarea"); ed.appendChild(inEd);
    const term = document.createElement("div"); term.className = "xterm"; const inTerm = document.createElement("textarea"); term.appendChild(inTerm);
    const key = (over: object) => ({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, key: "k", target: document.body, ...over });
    expect(isSwitcherKey(key({}))).toBe(true);
    expect(isSwitcherKey(key({ key: "K" }))).toBe(true);
    expect(isSwitcherKey(key({ shiftKey: true }))).toBe(false);
    expect(isSwitcherKey(key({ ctrlKey: false }))).toBe(false);
    expect(isSwitcherKey(key({ target: inEd }))).toBe(false);
    expect(isSwitcherKey(key({ target: inTerm }))).toBe(false);
  });
});
