import {
  ArrowDownAZ, ChevronsDownUp, ChevronsUpDown, Clock, Copy, ExternalLink, FolderInput, FolderOpen, FolderPlus, Pencil, Star,
  SquareArrowOutUpRight, SquareTerminal, StarOff, Tags, Trash2, Globe, History, TrendingUp, Lock, UserRound, Share2, Gauge,
} from "lucide-react";
import { serverDashboard } from "../../../lib/serverDashboard";
import { getFilesPlace } from "../../../lib/vaultPrefs";
import type { ContextMenuItem } from "../../ui/ContextMenu";
import { NEW_ENTRY_OPTIONS, type NewEntryKind } from "../../../lib/vaultCreate";
import type { SortMode, TreeNode } from "../../../lib/vaultTree";
import { EntryIcon } from "./EntryIcon";

export interface MenuHandlers {
  open: (n: TreeNode) => void;
  /** Open in a tab of its own (not the reusable preview tab). */
  openNewTab: (n: TreeNode) => void;
  /** SSH entries: open the server in the built-in terminal. */
  openTerminal: (n: TreeNode) => void;
  /** SSH entries: open the server's files in the remote file manager. */
  openFiles: (n: TreeNode) => void;
  /** The same, in the place the setting did not pick (a window when tabs are the default, and the other way round). */
  openFilesElsewhere: (n: TreeNode) => void;
  /** Logins: copy the username or password without opening the entry. */
  copyLogin: (n: TreeNode, field: "username" | "password") => void;
  rename: (n: TreeNode) => void;
  tags: (n: TreeNode) => void;
  star: (n: TreeNode) => void;
  duplicate: (n: TreeNode) => void;
  move: (n: TreeNode) => void;
  /** Share this note or folder (the "Share items" dialog opens with it ticked). */
  share?: (n: TreeNode) => void;
  trash: (n: TreeNode) => void;
  create: (kind: NewEntryKind | "folder", parent: string) => void;
  sort: (m: SortMode) => void;
  expandAll: () => void;
  collapseAll: () => void;
  groupBySite: boolean;
  setGroupBySite: (v: boolean) => void;
}

const icon = (el: JSX.Element) => <span className="inline-flex">{el}</span>;

function newItems(parent: string, h: MenuHandlers): ContextMenuItem[] {
  return [
    ...NEW_ENTRY_OPTIONS.map((o): ContextMenuItem => ({
      type: "item", label: `New ${o.label.toLowerCase()}`, icon: <EntryIcon kind={o.kind} size={14} />,
      onClick: () => h.create(o.kind, parent),
    })),
    { type: "item", label: "New folder", icon: icon(<FolderPlus size={14} />), onClick: () => h.create("folder", parent) },
  ];
}

/** Context-menu entries for a row (`node`) or the empty tree area (`node` null). */
export function buildMenu(node: TreeNode | null, sort: SortMode, h: MenuHandlers): ContextMenuItem[] {
  if (!node) {
    return [
      ...newItems("", h),
      { type: "separator" },
      { type: "label", label: "Sort by" },
      { type: "item", label: sort === "name" ? "Name  ✓" : "Name", icon: icon(<ArrowDownAZ size={14} />), onClick: () => h.sort("name") },
      { type: "item", label: sort === "modified" ? "Recently modified  ✓" : "Recently modified", icon: icon(<Clock size={14} />), onClick: () => h.sort("modified") },
      { type: "item", label: sort === "recent" ? "Recently used  ✓" : "Recently used", icon: icon(<History size={14} />), onClick: () => h.sort("recent") },
      { type: "item", label: sort === "used" ? "Most used  ✓" : "Most used", icon: icon(<TrendingUp size={14} />), onClick: () => h.sort("used") },
      { type: "separator" },
      { type: "item", label: "Expand all folders", icon: icon(<ChevronsUpDown size={14} />), onClick: h.expandAll },
      { type: "item", label: "Collapse all folders", icon: icon(<ChevronsDownUp size={14} />), onClick: h.collapseAll },
      { type: "separator" },
      { type: "item", label: h.groupBySite ? "Group logins by website  ✓" : "Group logins by website", icon: icon(<Globe size={14} />),
        onClick: () => h.setGroupBySite(!h.groupBySite) },
    ];
  }
  const star: ContextMenuItem = node.starred
    ? { type: "item", label: "Unstar", icon: icon(<StarOff size={14} />), onClick: () => h.star(node) }
    : { type: "item", label: "Star", icon: icon(<Star size={14} />), onClick: () => h.star(node) };

  if (node.dir) {
    return [
      { type: "label", label: `New in ${node.name}` },
      ...newItems(node.rel, h),
      { type: "separator" },
      { type: "item", label: "Rename", shortcut: "F2", icon: icon(<Pencil size={14} />), onClick: () => h.rename(node) },
      star,
      { type: "item", label: "Move to…", icon: icon(<FolderInput size={14} />), onClick: () => h.move(node) },
      ...(h.share ? [{ type: "item" as const, label: "Share…", icon: icon(<Share2 size={14} />), onClick: () => h.share?.(node) }] : []),
      { type: "separator" },
      { type: "item", label: "Move to Trash", shortcut: "Del", danger: true, icon: icon(<Trash2 size={14} />), onClick: () => h.trash(node) },
    ];
  }
  return [
    { type: "item", label: "Open", shortcut: "Enter", icon: icon(<ExternalLink size={14} />), onClick: () => h.open(node) },
    { type: "item", label: "Open in new tab", shortcut: "Ctrl+Enter", icon: icon(<SquareArrowOutUpRight size={14} />), onClick: () => h.openNewTab(node) },
    ...(node.kind === "login"
      ? [{ type: "item" as const, label: "Copy password", shortcut: "Ctrl+Shift+C", icon: icon(<Lock size={14} />), onClick: () => h.copyLogin(node, "password") },
        { type: "item" as const, label: "Copy username", shortcut: "Ctrl+Shift+U", icon: icon(<UserRound size={14} />), onClick: () => h.copyLogin(node, "username") }]
      : []),
    ...(node.kind === "ssh"
      ? [{ type: "item" as const, label: "Open in terminal", icon: icon(<SquareTerminal size={14} />), onClick: () => h.openTerminal(node) },
        { type: "item" as const, label: "Open file manager", icon: icon(<FolderOpen size={14} />), onClick: () => h.openFiles(node) },
        { type: "item" as const, label: getFilesPlace() === "tab" ? "Open file manager in new window" : "Open file manager in a tab",
          icon: icon(<SquareArrowOutUpRight size={14} />), onClick: () => h.openFilesElsewhere(node) },
        { type: "item" as const, label: "Server dashboard", icon: icon(<Gauge size={14} />), onClick: () => serverDashboard.open() }]
      : []),
    { type: "item", label: "Rename", shortcut: "F2", icon: icon(<Pencil size={14} />), onClick: () => h.rename(node) },
    { type: "item", label: "Edit tags…", icon: icon(<Tags size={14} />), onClick: () => h.tags(node) },
    star,
    { type: "separator" },
    { type: "item", label: "Duplicate", icon: icon(<Copy size={14} />), onClick: () => h.duplicate(node) },
    { type: "item", label: "Move to…", icon: icon(<FolderInput size={14} />), onClick: () => h.move(node) },
    ...(h.share ? [{ type: "item" as const, label: "Share…", icon: icon(<Share2 size={14} />), onClick: () => h.share?.(node) }] : []),
    { type: "separator" },
    { type: "item", label: "Move to Trash", shortcut: "Del", danger: true, icon: icon(<Trash2 size={14} />), onClick: () => h.trash(node) },
  ];
}
