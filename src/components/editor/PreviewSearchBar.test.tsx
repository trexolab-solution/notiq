// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PreviewSearchBar } from "./PreviewSearchBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

/** A rendered note with the search bar over it, searched for `word`. */
function search(html: string, word: string) {
  Element.prototype.scrollIntoView = () => {};
  const note = document.body.appendChild(document.createElement("div"));
  note.innerHTML = html;
  const host = document.body.appendChild(document.createElement("div"));
  act(() => { root = createRoot(host); root.render(<PreviewSearchBar containerEl={note} onClose={() => {}} />); });
  const input = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, word);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { note, host };
}

describe("PreviewSearchBar", () => {
  it("counts only text you can see, and leaves diagrams alone", () => {
    const { note, host } = search('<p>server</p><span class="katex-mathml">server</span><svg><text>server</text></svg><button>server</button>', "server");
    expect(host.textContent).toContain("1 of 1");
    expect(note.querySelector("svg text")?.textContent).toBe("server");
  });

  it("opens a closed <details> to show the match inside it", () => {
    const { note } = search("<details><summary>More</summary><p>hidden word</p></details>", "word");
    expect(note.querySelector("details")?.open).toBe(true);
  });
});
