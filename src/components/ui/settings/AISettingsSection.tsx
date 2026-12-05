import React, { useMemo, useState, useCallback } from "react";
import { Wand2, Plus, Trash2, CheckCircle, AlertCircle, Loader2 } from "lucide-react";
import { useAIPreferences } from "../../../store/selectors";
import { SettingRow } from "../SettingRow";
import { SettingsGroup, SettingsBlock } from "../SettingsGroup";
import { Toggle } from "../Toggle";
import { Select } from "../Select";
import { Slider } from "../Slider";
import { SegmentedControl } from "../SegmentedControl";
import { Button } from "../Button";
import { Input } from "../Input";
import { ProviderConfigCard } from "./ProviderConfigCard";
import { Dialog } from "../Dialog";
import { AI_PROVIDER_OPTIONS, AI_TRIGGER_MODE_OPTIONS } from "./settingsConstants";
import { providerRegistry, createCustomProviderConfig, validateBaseUrl } from "../../../lib/ai/providerRegistry";
import { aiListModels, aiComplete } from "../../../lib/ai/client";
import type { AIProvider, AITriggerMode } from "../../../types";
import type { SettingMeta } from "../../../lib/settingsIndex";
import type { ProviderConfig } from "../../../lib/ai/providerRegistry";

interface AISettingsSectionProps {
  /** Opens the guided onboarding wizard (mounted in App). */
  onRunSetup?: () => void;
}

export const AISettingsSection = React.memo(function AISettingsSection({ onRunSetup }: AISettingsSectionProps) {
  const {
    aiEnabled, setAiEnabled,
    aiProvider, setAiProvider,
    aiModel, setAiModel,
    aiFallbackProvider, setAiFallbackProvider,
    aiFallbackModel, setAiFallbackModel,
    aiAutocompleteEnabled, setAiAutocompleteEnabled,
    aiTriggerMode, setAiTriggerMode,
    aiDebounceMs, setAiDebounceMs,
    aiContextLines, setAiContextLines,
    setAiOnboarded,
    customProviders, setCustomProviders,
  } = useAIPreferences();

  // Fallback can be "none" or either provider that isn't the current default.
  const fallbackOptions = useMemo(
    () => [
      { value: "none", label: "None" },
      ...AI_PROVIDER_OPTIONS.filter((o) => o.value !== aiProvider),
      ...getCustomProviderOptions(),
    ],
    [aiProvider, customProviders],
  );

  // Custom provider dialog state
  const [showCustomDialog, setShowCustomDialog] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customRequiresKey, setCustomRequiresKey] = useState(true);
  const [customAuthHeader, setCustomAuthHeader] = useState("Authorization");
  const [customAuthScheme, setCustomAuthScheme] = useState<"bearer" | "custom">("bearer");
  const [customExtraHeaders, setCustomExtraHeaders] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // Parse custom providers from JSON string
  const getCustomProviders = useCallback((): ProviderConfig[] => {
    try {
      return JSON.parse(customProviders || "[]");
    } catch {
      return [];
    }
  }, [customProviders]);

  const getCustomProviderOptions = useCallback(() => {
    return getCustomProviders().map((p) => ({ value: p.id, label: p.label }));
  }, [getCustomProviders]);

  const saveCustomProviders = useCallback((providers: ProviderConfig[]) => {
    setCustomProviders(JSON.stringify(providers));
    // Also update the registry
    providerRegistry.customProviders = providers;
    providerRegistry.saveCustom();
  }, [setCustomProviders]);

  const handleAddCustomProvider = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomError(null);
    try {
      validateBaseUrl(customBaseUrl);
      const config = createCustomProviderConfig({
        name: customName,
        baseUrl: customBaseUrl,
        requiresApiKey: customRequiresKey,
        auth: customRequiresKey ? {
          header: customAuthHeader,
          scheme: customAuthScheme,
          extraHeaders: customExtraHeaders ? JSON.parse(customExtraHeaders) : undefined,
        } : undefined,
      });
      const providers = getCustomProviders();
      // Check for duplicate ID
      if (providers.some((p) => p.id === config.id)) {
        throw new Error(`A provider with name "${customName}" already exists`);
      }
      providers.push(config);
      saveCustomProviders(providers);
      // Close dialog and reset form
      setShowCustomDialog(false);
      setCustomName("");
      setCustomBaseUrl("");
      setCustomRequiresKey(true);
      setCustomAuthHeader("Authorization");
      setCustomAuthScheme("bearer");
      setCustomExtraHeaders("");
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "Failed to add provider");
    }
  }, [customName, customBaseUrl, customRequiresKey, customAuthHeader, customAuthScheme, customExtraHeaders, getCustomProviders, saveCustomProviders]);

  const handleDeleteCustomProvider = useCallback((id: string) => {
    const providers = getCustomProviders().filter((p) => p.id !== id);
    saveCustomProviders(providers);
    // Also remove from registry
    providerRegistry.deleteCustom(id);
  }, [getCustomProviders, saveCustomProviders]);

  const handleTestProvider = useCallback(async (providerId: string) => {
    setTestingProvider(providerId);
    setTestResult(null);
    try {
      // First try to list models
      const models = await aiListModels(providerId as AIProvider);
      // Then try a simple completion
      await aiComplete(
        [{ role: "user", content: "Hi" }],
        { provider: providerId as AIProvider, maxTokens: 5, noRetry: true, noFallback: true }
      );
      setTestResult({ success: true, message: `Connected! Found ${models.length} model(s).` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ success: false, message: `Failed: ${msg}` });
    } finally {
      setTestingProvider(null);
    }
  }, []);

  const runSetupAgain = () => {
    // Reset the first-run flag so the guided wizard behaves like a fresh setup.
    setAiOnboarded(false);
    onRunSetup?.();
  };

  const DEFAULT_PROVIDER = "cloud";

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup title="Status & provider" description="Turn AI on, pick where requests go, and optionally a backup provider.">
        <SettingRow
          id="ai.status.enabled"
          label="Enable AI"
          description="Autocomplete + AI actions in the editor."
          help="Master switch for all AI features. When off, nothing runs and no note text is ever sent anywhere."
          keywords={["ai", "assistant", "autocomplete", "master switch", "ollama", "openrouter", "llm"]}
          modified={aiEnabled}
          onReset={() => setAiEnabled(false)}
        >
          <Toggle value={aiEnabled} onChange={setAiEnabled} aria-label="Enable AI" />
        </SettingRow>

        {!aiEnabled ? (
          <SettingsBlock
            id="ai.status.off-notice"
            label="Turn on AI to configure it"
            description="Provider, model, API key and autocomplete settings appear once AI is enabled."
            keywords={["provider", "model", "api key", "ollama", "openrouter", "autocomplete", "ghost text", "fallback", "debounce", "context lines", "privacy"]}
          >
            <p className="text-xs text-[var(--color-text-muted)]">
              Turn on AI to configure your provider, API key, model, and autocomplete behaviour.
              Prefer a guided walkthrough? Use <b className="text-[var(--color-text)]">Run setup again</b> under Setup.
            </p>
          </SettingsBlock>
        ) : (
          <>
            <SettingRow
              id="ai.status.provider"
              label="Provider"
              description="Ollama Cloud, Local Ollama, OpenRouter, or NVIDIA NIM"
              help="Cloud/OpenRouter/NVIDIA need an API key and internet. Local runs models on your own machine via Ollama — free, offline, and private."
              keywords={["ollama cloud", "local ollama", "openrouter", "nvidia", "nim", "backend", "server", "default provider"]}
              modified={aiProvider !== DEFAULT_PROVIDER}
              onReset={() => setAiProvider(DEFAULT_PROVIDER)}
            >
              <Select
                value={aiProvider}
                onChange={(v) => setAiProvider(v as AIProvider)}
                options={AI_PROVIDER_OPTIONS}
                aria-label="AI provider"
                triggerStyle={{ minWidth: 200 }}
              />
            </SettingRow>

            <SettingRow
              id="ai.status.fallback"
              label="Fallback provider"
              description="Auto-retries here if the default provider hits an auth/quota error"
              help="When the default provider's request fails with an invalid/expired key, out-of-credits, or rate-limit error, Notiq transparently retries once against this provider instead. Other errors (network, server, bad request) are not retried here."
              keywords={["backup provider", "retry", "quota", "credits", "rate limit", "failover"]}
              modified={aiFallbackProvider !== "none"}
              onReset={() => setAiFallbackProvider("none")}
            >
              <Select
                value={aiFallbackProvider}
                onChange={(v) => setAiFallbackProvider(v as AIProvider | "none")}
                options={fallbackOptions}
                aria-label="Fallback provider"
              />
            </SettingRow>
          </>
        )}
      </SettingsGroup>

      {aiEnabled && (
        <>
          {/* Custom Providers Management */}
          <SettingsGroup title="Custom Providers" description="Add your own OpenAI-compatible endpoints (Groq, Together, Mistral, DeepSeek, LM Studio, vLLM, etc.).">
            <SettingRow
              id="ai.custom.add"
              label="Add custom provider"
              description="Name, base URL, API key requirement, and optional advanced auth settings"
              keywords={["custom", "provider", "groq", "together", "mistral", "deepseek", "lm studio", "vllm", "openai compatible", "byok"]}
            >
              <div className="flex flex-col gap-3">
                <Button variant="primary" size="sm" icon={<Plus size={13} />} onClick={() => setShowCustomDialog(true)}>
                  Add Provider
                </Button>
                {getCustomProviders().length > 0 && (
                  <div className="space-y-2">
                    {getCustomProviders().map((p) => (
                      <div key={p.id} className="flex items-center justify-between p-2 bg-[var(--color-bg-tertiary)] rounded-lg text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{p.label}</span>
                          <span className="px-1.5 py-0.5 bg-[var(--color-bg)] rounded text-[var(--color-text-muted)] font-mono">{p.baseUrl}</span>
                          {p.requiresApiKey && <span className="px-1.5 py-0.5 bg-yellow-500/20 text-yellow-400 rounded">API Key</span>}
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<CheckCircle size={12} />}
                            onClick={() => handleTestProvider(p.id)}
                            disabled={testingProvider === p.id}
                            aria-label={`Test ${p.label}`}
                          >
                            {testingProvider === p.id ? <Loader2 size={12} className="animate-spin" /> : "Test"}
                          </Button>
                          {testResult && testResult.success !== undefined && (
                            <span className={testResult.success ? "text-green-400" : "text-red-400"} style={{ fontSize: 10 }}>
                              {testResult.success ? "✓ Connected" : "✗ Failed"}
                            </span>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 size={12} />}
                            onClick={() => handleDeleteCustomProvider(p.id)}
                            className="text-red-400 hover:bg-red-500/10"
                            aria-label={`Delete ${p.label}`}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </SettingRow>
          </SettingsGroup>
        </>
      )}

      {aiEnabled && (
        <>
          <ProviderConfigCard provider={aiProvider} model={aiModel} onModelChange={setAiModel} role="default" />

          {aiFallbackProvider !== "none" && (
            <ProviderConfigCard
              provider={aiFallbackProvider}
              model={aiFallbackModel}
              onModelChange={setAiFallbackModel}
              role="fallback"
            />
          )}

          <SettingsGroup title="Autocomplete" description="Grey ghost-text suggestions while you type.">
            <SettingRow
              id="ai.autocomplete.enabled"
              label="Inline autocomplete"
              description="Grey ghost-text suggestions while typing"
              help="Shows grey ghost-text suggestions as you type. Press Tab to accept, Esc to dismiss."
              keywords={["ghost text", "suggestions", "completion", "tab", "typing"]}
              modified={!aiAutocompleteEnabled}
              onReset={() => setAiAutocompleteEnabled(true)}
            >
              <Toggle value={aiAutocompleteEnabled} onChange={setAiAutocompleteEnabled} aria-label="Inline autocomplete" />
            </SettingRow>

            {aiAutocompleteEnabled && (
              <>
                <SettingRow
                  id="ai.autocomplete.trigger"
                  label="Trigger"
                  description="Auto suggests on pause; Manual only on Alt+\\"
                  help="Auto requests a suggestion shortly after you stop typing. Manual only suggests when you press Alt+\\, which uses far less quota."
                  keywords={["auto", "manual", "alt", "quota", "when to suggest"]}
                  modified={aiTriggerMode !== "auto"}
                  onReset={() => setAiTriggerMode("auto")}
                >
                  <SegmentedControl
                    value={aiTriggerMode}
                    onChange={(v) => setAiTriggerMode(v as AITriggerMode)}
                    options={AI_TRIGGER_MODE_OPTIONS}
                    aria-label="Autocomplete trigger"
                  />
                </SettingRow>

                {aiTriggerMode === "auto" && (
                  <SettingRow
                    id="ai.autocomplete.debounce"
                    label="Debounce"
                    description="Idle time before an auto suggestion is requested"
                    help="How long to wait after you stop typing before requesting a suggestion. Higher = fewer requests (better for limited quota); lower = snappier."
                    keywords={["delay", "idle", "milliseconds", "ms", "pause", "requests"]}
                    modified={aiDebounceMs !== 400}
                    onReset={() => setAiDebounceMs(400)}
                  >
                    <Slider
                      value={aiDebounceMs} onChange={setAiDebounceMs}
                      min={150} max={1500} step={50}
                      formatValue={(v) => `${v} ms`}
                      aria-label="Autocomplete debounce"
                    />
                  </SettingRow>
                )}

                <SettingRow
                  id="ai.autocomplete.context-lines"
                  label="Context lines"
                  description="How many surrounding lines to send for context"
                  help="How many lines around your cursor are sent as context. More context can improve suggestions but makes each request larger and slower."
                  keywords={["context", "lines", "surrounding text", "prompt size", "privacy"]}
                  modified={aiContextLines !== 40}
                  onReset={() => setAiContextLines(40)}
                >
                  <Slider
                    value={aiContextLines} onChange={setAiContextLines}
                    min={10} max={120} step={10}
                    formatValue={(v) => `${v}`}
                    aria-label="Context lines"
                  />
                </SettingRow>
              </>
            )}
          </SettingsGroup>

          <SettingsGroup title="Privacy">
            <SettingsBlock
              id="ai.privacy.note"
              label="Where your data goes"
              description="API keys stay on this device; note text is only sent to the provider you choose."
              keywords={["privacy", "data", "api key", "keyring", "offline", "local", "send", "cloud"]}
            >
              <p className="text-xs leading-relaxed text-[var(--color-text-muted)]">
                API keys are stored on this device in the OS keyring and sent only to their own provider.
                Text around your cursor is sent to the provider you selected when a suggestion or AI action runs.
                Local Ollama keeps everything on your machine.
              </p>
            </SettingsBlock>
          </SettingsGroup>
        </>
      )}

      {onRunSetup && (
        <SettingsGroup title="Setup">
          <SettingRow
            id="ai.setup.run"
            label="Run setup again"
            description="Open the guided walkthrough for provider, key and model."
            keywords={["wizard", "onboarding", "guided", "walkthrough", "configure"]}
          >
            <Button className="settings-btn" variant="ghost" size="sm" icon={<Wand2 size={13} />} onClick={runSetupAgain}>
              Run setup again
            </Button>
          </SettingRow>
        </SettingsGroup>
      )}

      {/* Custom Provider Dialog */}
      {showCustomDialog && (
        <Dialog onClose={() => setShowCustomDialog(false)} title="Add Custom Provider" size={520}>
          <form onSubmit={handleAddCustomProvider} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="custom-name">Name</label>
              <Input
                id="custom-name"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Groq, Together, Mistral, etc."
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="custom-baseurl">Base URL</label>
              <Input
                id="custom-baseurl"
                type="url"
                value={customBaseUrl}
                onChange={(e) => setCustomBaseUrl(e.target.value)}
                placeholder="https://api.groq.com/openai/v1"
                required
              />
              <p className="text-xs text-[var(--color-text-muted)]">OpenAI-compatible endpoint (must end with /v1)</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="custom-requires-key"
                checked={customRequiresKey}
                onChange={(e) => setCustomRequiresKey(e.target.checked)}
                className="w-4 h-4"
              />
              <label className="text-sm" htmlFor="custom-requires-key">Requires API Key</label>
            </div>

            {customRequiresKey && (
              <fieldset className="flex flex-col gap-3 p-3 bg-[var(--color-bg-tertiary)] rounded-lg border border-[var(--color-border)]">
                <legend className="text-xs font-medium text-[var(--color-text-muted)]">Advanced Auth (optional)</legend>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium" htmlFor="custom-auth-header">Auth Header</label>
                  <Input
                    id="custom-auth-header"
                    value={customAuthHeader}
                    onChange={(e) => setCustomAuthHeader(e.target.value)}
                    placeholder="Authorization"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium" htmlFor="custom-auth-scheme">Auth Scheme</label>
                  <Select
                    value={customAuthScheme}
                    onChange={(v) => setCustomAuthScheme(v as "bearer" | "custom")}
                    options={[
                      { value: "bearer", label: "Bearer Token (Authorization: Bearer <key>)" },
                      { value: "custom", label: "Custom Header (e.g., api-key: <key> for Azure)" },
                    ]}
                    aria-label="Auth scheme"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium" htmlFor="custom-extra-headers">Extra Headers (JSON)</label>
                  <Input
                    id="custom-extra-headers"
                    value={customExtraHeaders}
                    onChange={(e) => setCustomExtraHeaders(e.target.value)}
                    placeholder='{"HTTP-Referer": "https://notiq.app", "X-Title": "Notiq"}'
                  />
                  <p className="text-xs text-[var(--color-text-muted)]">For OpenRouter-style referer/title headers</p>
                </div>
              </fieldset>
            )}

            {customError && (
              <div className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 border border-red-500/20 rounded p-2">
                <AlertCircle size={14} />
                <span>{customError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setShowCustomDialog(false)}>Cancel</Button>
              <Button type="submit" icon={<Plus size={13} />}>Add Provider</Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
});

/** Every searchable setting this section renders (see lib/settingsIndex.ts). */
export const SETTINGS_INDEX: SettingMeta[] = [
  { id: "ai.status.enabled", section: "ai", group: "Status & provider", label: "Enable AI",
    description: "Autocomplete + AI actions in the editor.",
    keywords: ["ai", "assistant", "autocomplete", "master switch", "ollama", "openrouter", "llm"] },
  { id: "ai.status.off-notice", section: "ai", group: "Status & provider", label: "Turn on AI to configure it",
    description: "Provider, model, API key and autocomplete settings appear once AI is enabled.",
    keywords: ["provider", "model", "api key", "ollama", "openrouter", "autocomplete", "ghost text", "fallback", "debounce", "context lines", "privacy"] },
  { id: "ai.status.provider", section: "ai", group: "Status & provider", label: "Provider",
    description: "Ollama Cloud, Local Ollama, OpenRouter, or NVIDIA NIM",
    keywords: ["ollama cloud", "local ollama", "openrouter", "nvidia", "nim", "backend", "server", "default provider"] },
  { id: "ai.status.fallback", section: "ai", group: "Status & provider", label: "Fallback provider",
    description: "Auto-retries here if the default provider hits an auth/quota error",
    keywords: ["backup provider", "retry", "quota", "credits", "rate limit", "failover"] },
  { id: "ai.custom.add", section: "ai", group: "Custom Providers", label: "Add custom provider",
    description: "Name, base URL, API key requirement, and optional advanced auth settings",
    keywords: ["custom", "provider", "groq", "together", "mistral", "deepseek", "lm studio", "vllm", "openai compatible", "byok"] },
  { id: "ai.models.key", section: "ai", group: "Model & API key", label: "API key",
    description: "Paste your API key for the default provider; it is stored locally and never shown again.",
    keywords: ["api key", "token", "secret", "keyring", "credentials", "save key", "delete key", "ollama", "openrouter"] },
  { id: "ai.models.local", section: "ai", group: "Model & API key", label: "Local Ollama",
    description: "No key needed. Make sure Ollama is running (ollama serve).",
    keywords: ["ollama", "local", "serve", "offline", "no key", "localhost", "connection"] },
  { id: "ai.models.model", section: "ai", group: "Model & API key", label: "Model",
    description: "The model used for autocomplete and AI actions, with refresh and a connection test.",
    keywords: ["model", "picker", "test connection", "refresh models", "ollama", "openrouter", "qwen", "coder"] },
  { id: "ai.models.get-key", section: "ai", group: "Model & API key", label: "Get an API key",
    description: "Link to create a key for the default provider (Ollama Cloud or OpenRouter).",
    keywords: ["sign up", "create key", "free tier", "credits", "quota", "ollama", "openrouter", "link"] },
  { id: "ai.fallback.key", section: "ai", group: "Fallback model & API key", label: "Fallback API key",
    description: "Paste your API key for the fallback provider.",
    keywords: ["api key", "token", "secret", "keyring", "credentials", "save key", "delete key", "ollama", "openrouter"] },
  { id: "ai.fallback.local", section: "ai", group: "Fallback model & API key", label: "Fallback: Local Ollama",
    description: "No key needed. Make sure Ollama is running (ollama serve).",
    keywords: ["ollama", "local", "serve", "offline", "no key", "localhost", "connection"] },
  { id: "ai.fallback.model", section: "ai", group: "Fallback model & API key", label: "Fallback model",
    description: "The model used only when the default provider fails, with refresh and a connection test.",
    keywords: ["model", "picker", "test connection", "refresh models", "ollama", "openrouter", "qwen", "coder"] },
  { id: "ai.fallback.get-key", section: "ai", group: "Fallback model & API key", label: "Get a fallback API key",
    description: "Link to create a key for the fallback provider (Ollama Cloud or OpenRouter).",
    keywords: ["sign up", "create key", "free tier", "credits", "quota", "ollama", "openrouter", "link"] },
  { id: "ai.autocomplete.enabled", section: "ai", group: "Autocomplete", label: "Inline autocomplete",
    description: "Grey ghost-text suggestions while typing",
    keywords: ["ghost text", "suggestions", "completion", "tab", "typing"] },
  { id: "ai.autocomplete.trigger", section: "ai", group: "Autocomplete", label: "Trigger",
    description: "Auto suggests on pause; Manual only on Alt+\\",
    keywords: ["auto", "manual", "alt", "quota", "when to suggest"] },
  { id: "ai.autocomplete.debounce", section: "ai", group: "Autocomplete", label: "Debounce",
    description: "Idle time before an auto suggestion is requested",
    keywords: ["delay", "idle", "milliseconds", "ms", "pause", "requests"] },
  { id: "ai.autocomplete.context-lines", section: "ai", group: "Autocomplete", label: "Context lines",
    description: "How many surrounding lines to send for context",
    keywords: ["context", "lines", "surrounding text", "prompt size", "privacy"] },
  { id: "ai.privacy.note", section: "ai", group: "Privacy", label: "Where your data goes",
    description: "API keys stay on this device; note text is only sent to the provider you choose.",
    keywords: ["privacy", "data", "api key", "keyring", "offline", "local", "send", "cloud"] },
  { id: "ai.setup.run", section: "ai", group: "Setup", label: "Run setup again",
    description: "Open the guided walkthrough for provider, key and model.",
    keywords: ["wizard", "onboarding", "guided", "walkthrough", "configure"] },
];
