import { Info } from "lucide-react";
import { ServerPopover } from "./ServerPopover";
import { formatUptime, type ServerReading } from "../../lib/serverOverview";

/** The "i" beside the server overview: host name, system, kernel, uptime and processor, in a small popover. */
export function ServerDetailsButton({ reading: r }: { reading: ServerReading }) {
  const rows: [string, string][] = [
    ["Host name", r.hostname ?? "–"],
    ["Operating system", r.os ?? "Linux"],
    ["Kernel", [r.kernel, r.arch].filter(Boolean).join(" · ") || "–"],
    ["Up for", r.uptimeSecs === null ? "–" : formatUptime(r.uptimeSecs)],
    ...(r.cpuModel ? [["Processor", r.cpuModel] as [string, string]] : []),
  ];
  return (
    <ServerPopover label="Server details" icon={<Info size={13} />}>
      <dl className="flex flex-col px-3.5 py-1.5">
        {rows.map(([term, value]) => (
          <div key={term} className="grid grid-cols-[6.5rem_1fr] items-baseline gap-3 border-b border-[var(--color-border)]/60 py-2 last:border-b-0">
            <dt className="text-[11px] text-[var(--color-text-muted)]">{term}</dt>
            <dd className="min-w-0 select-text break-words text-right text-[13px] tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </ServerPopover>
  );
}
