import { useEffect, useRef, useState } from "react";
import { Search, Folder, File } from "lucide-react";
import { Dialog, DialogBody, DialogButton } from "../ui/Dialog";
import { joinRemote, sftpList, type RemoteEntry } from "../../lib/sftp";

type Hit = { dir: string; entry: RemoteEntry };
export function RemoteSearch({
  id,
  path,
  hidden,
  close,
  pick,
}: {
  id: number;
  path: string;
  hidden: boolean;
  close: () => void;
  pick: (hit: Hit) => void;
}) {
  const [query, set] = useState("");
  const [hits, results] = useState<Hit[]>([]);
  const [status, say] = useState("Search this folder and its subfolders by name. Links are skipped.");
  const [busy, wait] = useState(false);
  const token = useRef(0);
  useEffect(
    () => () => {
      token.current++;
    },
    [id, path],
  );
  async function run() {
    const q = query.trim().toLowerCase();
    if (!q || busy) return;
    const mine = ++token.current;
    const folders = [path],
      found: Hit[] = [];
    let skipped = 0,
      index = 0;
    wait(true);
    results([]);
    while (index < folders.length && index < 250 && found.length < 100) {
      const dir = folders[index++];
      try {
        const list = await sftpList(id, dir);
        if (token.current !== mine) return;
        for (const entry of list.entries) {
          if (
            entry.link ||
            entry.kind === "other" ||
            (!hidden && entry.name.startsWith(".")) ||
            [".", ".."].includes(entry.name) ||
            entry.name.includes("/")
          )
            continue;
          if (entry.kind === "dir" && folders.length < 251) folders.push(joinRemote(dir, entry.name));
          if (entry.name.toLowerCase().includes(q)) found.push({ dir, entry });
          if (found.length === 100) break;
        }
      } catch {
        if (token.current !== mine) return;
        skipped++;
      }
      results([...found]);
      say(`${found.length} matches · ${index} folders checked · ${skipped} unavailable`);
    }
    if (index < folders.length || found.length === 100) say((s) => s + " · Limit reached, narrow your search");
    wait(false);
  }
  return (
    <Dialog title="Search remote files" icon={<Search />} onClose={close} size="lg">
      <DialogBody>
        <p className="truncate text-xs mb-2" title={path}>
          {path}
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) {
              token.current++;
              wait(false);
              say((s) => s + " · Stopped");
            } else void run();
          }}
        >
          <input
            disabled={busy}
            autoFocus
            aria-label="File or folder name"
            placeholder="File or folder name"
            value={query}
            onChange={(e) => set(e.target.value)}
            className="flex-1 rounded-md p-2 bg-[var(--color-bg)] border border-[var(--color-border)]"
          />
          <DialogButton variant="primary" type="submit" disabled={!query.trim()}>
            {busy ? "Stop" : "Search"}
          </DialogButton>
        </form>
        <p role="status" className="my-2 text-xs text-[var(--color-text-muted)]">
          {status}
        </p>
        <div className="max-h-72 overflow-auto">
          {hits.map((hit) => (
            <button
              key={joinRemote(hit.dir, hit.entry.name)}
              className="flex w-full items-center gap-2 hover:bg-[var(--color-bg-tertiary)] rounded py-2 px-1 text-sm"
              onClick={() => pick(hit)}
            >
              {hit.entry.kind === "file" ? <File size={14} /> : <Folder size={14} />}
              <span className="truncate">{hit.entry.name}</span>
              <span className="truncate ml-auto text-xs opacity-70">{hit.dir}</span>
            </button>
          ))}
        </div>
      </DialogBody>
    </Dialog>
  );
}
