import { useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronRight, Plug, Plus, X } from "lucide-react";
import { Dialog, DialogBody, DialogFooter, DialogButton } from "../Dialog";
import { Input } from "../Input";
import { PasswordInput } from "../PasswordInput";
import { Toggle } from "../Toggle";
import { RadioCards } from "../RadioCards";
import {
  createCustomProviderConfig, validateBaseUrl,
  type ProviderAuthConfig, type ProviderConfig,
} from "../../../lib/ai/providerRegistry";

type AuthStyle = "bearer" | "custom";

interface Preset {
  name: string;
  baseUrl: string;
  requiresKey: boolean;
  extraHeaders?: Record<string, string>;
}

/** One-click starting points. They only fill the form — nothing is saved until "Add provider". */
const PRESETS: Preset[] = [
  { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", requiresKey: true },
  { name: "Together", baseUrl: "https://api.together.xyz/v1", requiresKey: true },
  { name: "Mistral", baseUrl: "https://api.mistral.ai/v1", requiresKey: true },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", requiresKey: true },
  { name: "LM Studio", baseUrl: "http://localhost:1234/v1", requiresKey: false },
];

const HEADER_NAME = /^[A-Za-z0-9-]+$/;

interface HeaderRow { id: number; name: string; value: string }

const OPENROUTER_HEADERS = [["HTTP-Referer", "https://notiq.app"], ["X-Title", "Notiq"]] as const;

/** Turns the header rows into a record, or says what is wrong with the first bad row. Empty rows are ignored. */
function readHeaders(rows: HeaderRow[]): { headers?: Record<string, string>; error?: string } {
  const headers: Record<string, string> = {};
  for (const r of rows) {
    const name = r.name.trim();
    if (!name && !r.value.trim()) continue;
    if (!HEADER_NAME.test(name)) return { error: name ? `"${name}" is not a valid header name.` : "Every header needs a name." };
    if (!r.value.trim()) return { error: `Give "${name}" a value.` };
    if (name.toLowerCase() in Object.fromEntries(Object.keys(headers).map((k) => [k.toLowerCase(), 1]))) return { error: `"${name}" is listed twice.` };
    headers[name] = r.value.trim();
  }
  return { headers };
}

function Field({ label, hint, error, htmlFor, children }: {
  label: string; hint?: ReactNode; error?: string | null; htmlFor: string; children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-[var(--color-text)]">{label}</label>
      {children}
      {error
        ? <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>
        : hint && <p className="text-xs text-[var(--color-text-muted)]">{hint}</p>}
    </div>
  );
}

interface CustomProviderDialogProps {
  /** Ids already taken (built-in + custom), to refuse a duplicate name. */
  existingIds: string[];
  onAdd: (provider: ProviderConfig, apiKey: string) => void;
  onClose: () => void;
}

/** "Add custom provider": name, endpoint, key requirement, and an optional advanced section. */
export function CustomProviderDialog({ existingIds, onAdd, onClose }: CustomProviderDialogProps) {
  const uid = useId();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [requiresKey, setRequiresKey] = useState(true);
  const [apiKey, setApiKey] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [authStyle, setAuthStyle] = useState<AuthStyle>("bearer");
  const [authHeader, setAuthHeader] = useState("");
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const nextId = useRef(1);
  const addRow = (name = "", value = "") => setRows((r) => [...r, { id: nextId.current++, name, value }]);
  const editRow = (id: number, patch: Partial<HeaderRow>) => setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const touch = (k: string) => setTouched((t) => (t[k] ? t : { ...t, [k]: true }));

  const nameError = useMemo(() => {
    if (!name.trim()) return "Give the provider a name.";
    const id = createCustomProviderConfig({ name, baseUrl: "https://x", requiresApiKey: false }).id;
    if (id === "custom-") return "Use letters or numbers in the name.";
    if (existingIds.includes(id)) return `"${name.trim()}" already exists.`;
    return null;
  }, [name, existingIds]);

  const urlError = useMemo(() => {
    if (!baseUrl.trim()) return "Enter the endpoint URL.";
    try { validateBaseUrl(baseUrl); return null; } catch (e) { return e instanceof Error ? e.message : "Invalid URL"; }
  }, [baseUrl]);

  const headerNameError = authStyle === "custom" && requiresKey && !HEADER_NAME.test(authHeader.trim())
    ? "Enter the header name, e.g. api-key." : null;
  const headers = useMemo(() => readHeaders(rows), [rows]);

  const valid = !nameError && !urlError && !headerNameError && !headers.error;
  const advancedHasError = !!headerNameError || !!headers.error;

  const applyPreset = (p: Preset) => {
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setRequiresKey(p.requiresKey);
    setAuthStyle("bearer");
    setAuthHeader("");
    setRows(Object.entries(p.extraHeaders ?? {}).map(([name, value]) => ({ id: nextId.current++, name, value })));
    setTouched({});
  };

  const submit = () => {
    setTouched({ name: true, url: true, header: true, headers: true });
    if (!valid) { if (advancedHasError) setAdvancedOpen(true); return; }
    const auth: ProviderAuthConfig = {};
    if (requiresKey && authStyle === "custom") { auth.scheme = "custom"; auth.header = authHeader.trim(); }
    if (headers.headers && Object.keys(headers.headers).length) auth.extraHeaders = headers.headers;
    onAdd(createCustomProviderConfig({
      name: name.trim(), baseUrl, requiresApiKey: requiresKey,
      auth: Object.keys(auth).length ? auth : undefined,
    }), requiresKey ? apiKey.trim() : "");
  };

  return (
    <Dialog
      title="Add custom provider"
      icon={<Plug size={16} />}
      size={540}
      onClose={onClose}
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <DialogBody>
        <div className="flex flex-col gap-5">
          <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            Connect any OpenAI-compatible endpoint. Your API key is stored in the OS keyring and only ever sent to this URL.
          </p>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--color-text-muted)]">Start from</span>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="px-2.5 py-1 text-xs rounded-full cursor-pointer border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] text-[var(--color-text)] hover:border-[var(--color-primary)] transition-colors"
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          <Field label="Name" htmlFor={`${uid}-name`} error={touched.name ? nameError : null} hint="Shown in the provider list.">
            <Input
              id={`${uid}-name`} value={name} placeholder="e.g. Groq" autoComplete="off" autoFocus
              onChange={(e) => setName(e.target.value)} onBlur={() => touch("name")}
              aria-invalid={touched.name && !!nameError}
            />
          </Field>

          <Field
            label="Base URL" htmlFor={`${uid}-url`} error={touched.url ? urlError : null}
            hint="The OpenAI-compatible endpoint, usually ending in /v1. HTTPS only — plain HTTP works for localhost."
          >
            <Input
              id={`${uid}-url`} value={baseUrl} placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false}
              onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => touch("url")}
              aria-invalid={touched.url && !!urlError}
            />
          </Field>

          <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--color-border)] px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--color-text)]">API key required</div>
              <p className="text-xs text-[var(--color-text-muted)]">Turn off for local servers such as LM Studio or vLLM.</p>
            </div>
            <Toggle value={requiresKey} onChange={setRequiresKey} aria-label="API key required" />
          </div>

          {requiresKey && (
            <Field
              label="API key" htmlFor={`${uid}-key`}
              hint="Kept in your OS keyring and sent only to this provider. You can also add it later under Model & API key."
            >
              <PasswordInput
                id={`${uid}-key`} value={apiKey} placeholder="Paste your API key" autoComplete="off" spellCheck={false}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </Field>
          )}

          <div className="rounded-lg border border-[var(--color-border)]">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((o) => !o)}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-[13px] font-medium cursor-pointer text-[var(--color-text)]"
            >
              <ChevronRight size={14} className={`transition-transform ${advancedOpen ? "rotate-90" : ""}`} />
              Advanced
              <span className="text-xs font-normal text-[var(--color-text-muted)]">
                {advancedHasError ? "needs attention" : "how the key is sent, extra headers"}
              </span>
            </button>
            {advancedOpen && (
              <div className="flex flex-col gap-5 border-t border-[var(--color-border)] px-3 py-4">
                <p className="text-xs text-[var(--color-text-muted)]">Most providers work without changing anything here.</p>

                {requiresKey && (
                  <div className="flex flex-col gap-2">
                    <span className="text-[13px] font-medium text-[var(--color-text)]">How your API key is sent</span>
                    <RadioCards<AuthStyle>
                      label="How your API key is sent"
                      value={authStyle}
                      onChange={setAuthStyle}
                      options={[
                        { value: "bearer", title: "Standard", badge: "Most providers", description: "Authorization: Bearer <your key>" },
                        { value: "custom", title: "Custom header", description: "For Azure OpenAI and similar: <header>: <your key>" },
                      ]}
                    />
                    {authStyle === "custom" && (
                      <Field label="Header name" htmlFor={`${uid}-header`} error={touched.header ? headerNameError : null}>
                        <Input
                          id={`${uid}-header`} value={authHeader} placeholder="api-key" autoComplete="off" spellCheck={false}
                          onChange={(e) => setAuthHeader(e.target.value)} onBlur={() => touch("header")}
                        />
                        <div className="flex gap-1.5 pt-0.5">
                          {["api-key", "x-api-key"].map((h) => (
                            <button key={h} type="button" onClick={() => setAuthHeader(h)}
                              className="px-2 py-0.5 text-[11px] font-mono rounded-full cursor-pointer border border-[var(--color-border)] text-[var(--color-text-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-text)] transition-colors">
                              {h}
                            </button>
                          ))}
                        </div>
                      </Field>
                    )}
                    <p className="font-mono text-[11px] text-[var(--color-text-muted)]" aria-live="polite">
                      Sent as: {authStyle === "custom" ? (authHeader.trim() || "<header>") : "Authorization"}: {authStyle === "custom" ? "" : "Bearer "}••••••
                    </p>
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--color-text)]">Extra headers</span>
                    {rows.length === 0 && (
                      <button type="button" onClick={() => OPENROUTER_HEADERS.forEach(([n, v]) => addRow(n, v))}
                        className="text-xs cursor-pointer text-[var(--color-primary)] hover:underline">
                        Use OpenRouter's
                      </button>
                    )}
                  </div>
                  {rows.length === 0 && (
                    <p className="text-xs text-[var(--color-text-muted)]">Optional name/value pairs sent with every request, such as OpenRouter's HTTP-Referer.</p>
                  )}
                  {rows.map((r) => (
                    <div key={r.id} className="flex items-center gap-1.5">
                      <Input value={r.name} placeholder="Header" aria-label="Header name" autoComplete="off" spellCheck={false}
                        className="!w-[38%] font-mono !text-xs" onChange={(e) => editRow(r.id, { name: e.target.value })} onBlur={() => touch("headers")} />
                      <Input value={r.value} placeholder="Value" aria-label="Header value" autoComplete="off" spellCheck={false}
                        className="font-mono !text-xs" onChange={(e) => editRow(r.id, { value: e.target.value })} onBlur={() => touch("headers")} />
                      <button type="button" aria-label="Remove header" onClick={() => setRows((x) => x.filter((y) => y.id !== r.id))}
                        className="flex shrink-0 items-center justify-center w-7 h-7 rounded-md cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 transition-colors">
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                  {touched.headers && headers.error && <p role="alert" className="text-xs text-[var(--color-danger)]">{headers.error}</p>}
                  <button type="button" onClick={() => addRow()}
                    className="inline-flex w-fit items-center gap-1 text-xs font-medium cursor-pointer text-[var(--color-primary)] hover:underline">
                    <Plus size={12} /> Add header
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel onClick={onClose}>Cancel</DialogButton>
        <DialogButton type="submit" variant="primary" disabled={!name.trim() || !baseUrl.trim()}>Add provider</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
