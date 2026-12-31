// Only inspect visible shell prompts on demand. Never log keystrokes or save scrollback.
export function recentCommands(lines: string[]) {
  const out = new Set<string>();
  for (const line of lines.reverse()) {
    const cmd = line
      .match(/^(?:PS [^>]+>|[a-z]:\\[^>]*>|(?:[^\s]+@[^\s]+|\[[^\]]+\]|~)?[$#%❯])\s*(.+)$/i)?.[1]
      ?.trim();
    if (
      !cmd ||
      cmd.length > 500 ||
      /[\x00-\x1f\x7f]|password|passwd|secret|token|api[_-]?key|authorization|bearer\s|:\/\/[^/]*@|(?:^|\s)-p\S/i.test(
        cmd,
      )
    )
      continue;
    out.add(cmd);
    if (out.size >= 100) break;
  }
  return [...out];
}
