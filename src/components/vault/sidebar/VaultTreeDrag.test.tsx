// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildTree, flattenTree } from "../../../lib/vaultTree";
import type { VaultItem } from "../../../lib/vault";
import { VaultTree } from "./VaultTree";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (rel: string): VaultItem => ({ rel, ext: rel.endsWith(".nqv") ? "login" : "", updated: 0, dir: !rel.endsWith(".nqv"), tags: [], starred: false, trashed_at: null });
const ITEMS = [item("Work"), item("a.nqv"), item("b.nqv"), item("c.nqv")];
const noop = () => {};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; vi.restoreAllMocks(); });

/** Ticks `checked`, grabs `grab` and lets go on the folder row "Work"; returns what the tree asked to move. */
async function drag(checked: string[], grab: string) {
  const onMove = vi.fn();
  const onMoveMany = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <VaultTree rows={flattenTree(buildTree(ITEMS), () => true)} starred={[]} starredOpen onStarredOpen={noop} isExpanded={() => true}
        selectedKey={null} openRels={new Set()} editingKey={null} renderEditor={() => null} creating={null} empty={null}
        checked={new Set(checked)} onCheckedChange={noop}
        onSelectKey={noop} onActivate={noop} onToggle={noop} onRename={noop} onTrash={noop} onMenu={noop} onMove={onMove} onMoveMany={onMoveMany} />,
    );
  });
  // No layout in the test environment: stack the rows, 30px each.
  const rows = () => [...host!.querySelectorAll<HTMLElement>("[role=treeitem]")];
  const y = (el: Element) => { const i = rows().findIndex((r) => r === el || r.contains(el)); return i < 0 ? -1000 : 100 + i * 30; };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const t = y(this);
    return { x: 0, y: t, left: 0, top: t, right: 300, bottom: t + 30, width: 300, height: 30, toJSON() { return this; } } as DOMRect;
  });
  const at = (label: string) => rows().find((r) => [...r.querySelectorAll("span")].some((x) => x.textContent === label))!;
  const ptr = (type: string, init: PointerEventInit, el: EventTarget) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, ...init }));
  const from = at(grab.replace(".nqv", "")), to = at("Work");
  const gy = y(from) + 15, ty = y(to) + 15;
  await act(async () => { ptr("pointerdown", { clientX: 40, clientY: gy }, from); });
  await act(async () => { ptr("pointermove", { clientX: 40, clientY: gy - 10 }, document); });
  await act(async () => { ptr("pointermove", { clientX: 40, clientY: ty }, document); });
  await act(async () => { ptr("pointerup", { clientX: 40, clientY: ty }, document); });
  return { onMove, onMoveMany };
}

describe("dragging ticked rows in the vault tree", () => {
  it("moves every ticked row when one of them is dragged", async () => {
    const { onMove, onMoveMany } = await drag(["a.nqv", "b.nqv"], "a.nqv");
    expect(onMoveMany).toHaveBeenCalledWith(["a.nqv", "b.nqv"], "Work");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("moves only the grabbed row when it is not one of the ticked ones", async () => {
    const { onMove, onMoveMany } = await drag(["a.nqv", "b.nqv"], "c.nqv");
    expect(onMove).toHaveBeenCalledWith("c.nqv", "Work");
    expect(onMoveMany).not.toHaveBeenCalled();
  });
});
