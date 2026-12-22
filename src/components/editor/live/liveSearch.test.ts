// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { liveSearch, matchCount, openFind } from "./liveSearch";

let view: EditorView | null = null;
afterEach(() => { view?.destroy(); view = null; document.body.innerHTML = ""; });

const make = (doc: string) => {
  view = new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [liveSearch] }) });
  return view;
};
const type = (label: string, value: string) => {
  const input = view!.dom.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (title: string) => view!.dom.querySelector<HTMLButtonElement>(`button[title^="${title}"]`)!.click();

describe("live find and replace", () => {
  it("counts matches and steps through them", () => {
    openFind(make("one two one two one"), false);
    type("Find", "one");
    expect(matchCount(view!)).toBe("1 of 3");
    press("Next match");
    expect(matchCount(view!)).toBe("2 of 3");
    press("Previous match");
    expect(view!.state.selection.main.from).toBe(0);
    type("Find", "zzz");
    expect(matchCount(view!)).toBe("No results");
  });

  it("replaces all, honouring match case", () => {
    openFind(make("Cat cat"), true);
    press("Match case");
    type("Find", "cat");
    type("Replace", "dog");
    press("Replace all");
    expect(view!.state.doc.toString()).toBe("Cat dog");
  });

  it("opens on Ctrl+F when the focus is not in the text, but leaves other fields alone", () => {
    const v = make("x");
    v.dispatch({ selection: EditorSelection.cursor(0) });
    const other = document.body.appendChild(document.createElement("input"));
    const key = (target: Element) => { const e = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }); target.dispatchEvent(e); return e.defaultPrevented; };
    expect(key(other)).toBe(false);
    expect(key(document.body)).toBe(true);
    expect(v.dom.querySelector(".cm-live-find")).not.toBeNull();
  });
});
