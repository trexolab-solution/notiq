import type { EditorMode } from "../types";

/** A saved mode as one that still exists: "split", "rich" and anything unknown open in Live. */
export const toEditorMode = (saved: unknown): EditorMode =>
  saved === "markdown" || saved === "preview" ? saved : "live";
