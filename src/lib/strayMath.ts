/**
 * A `$$` line with no partner before the next blank line is just text. Without this, one stray `$$` turns everything
 * after it into a math block. (LaTeX itself does not allow a blank line inside display math.) Keeps the line count.
 */
export function escapeStrayMath(md: string): string {
  if (!md.includes("$$")) return md;
  const lines = md.split("\n");
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const f = /^(`{3,}|~{3,})/.exec(t);
    if (fence) { if (f && f[1].startsWith(fence) && t === f[1]) fence = ""; continue; }
    if (f) { fence = f[1]; continue; }
    if (t !== "$$") continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trim() && lines[end].trim() !== "$$") end++;
    if (end < lines.length && lines[end].trim() === "$$") i = end;
    else lines[i] = lines[i].replace("$$", "\\$\\$");
  }
  return lines.join("\n");
}
