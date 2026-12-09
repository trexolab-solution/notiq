import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { releaseNotesBody } from "../../lib/releaseNotes";

/** Only web links are followed; anything else (javascript:, file:, data:…) is dropped. */
const safeUrl = (url: string) => (/^https?:\/\//i.test(url.trim()) ? url : "");

/**
 * A release note as a markdown preview: headings, **bold**, `code`, lists, links and tables, in the dialog's own
 * type. Never HTML (it is skipped), never images; a link opens in the browser, not in this window.
 */
export const ReleaseNotesView = React.memo(function ReleaseNotesView({ notes }: { notes: string | null | undefined }) {
  const body = releaseNotesBody(notes);
  if (!body) return null;
  return (
    <div className="dlg-notes dlg-md" data-testid="update-notes">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={safeUrl}
        components={{
          img: () => null,
          a: ({ href, children }) => (
            <a href={href} rel="noreferrer noopener" onClick={(e) => { e.preventDefault(); if (href) void openUrl(href).catch(() => {}); }}>{children}</a>
          ),
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
});
