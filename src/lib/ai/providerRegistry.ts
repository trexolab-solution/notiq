/**
 * Provider Registry — single source of truth for all AI providers (built-in + custom).
 * Adding a new built-in provider = add to BUILTIN_PROVIDERS.
 * Custom providers are stored in localStorage and merged at runtime.
 */
import type { AIProvider } from "../../types";

export interface ProviderAuthConfig {
  /** Header name for auth (default: "Authorization") */
  header?: string;
  /** Auth scheme (default: "bearer") */
  scheme?: "bearer" | "custom";
  /** Extra static headers to send with every request */
  extraHeaders?: Record<string, string>;
}

export interface ProviderConfig {
  /** Unique identifier — used as key in registry, keyring account, storage keys */
  id: string;
  /** Human-readable label for UI */
  label: string;
  /** Base URL for OpenAI-compatible API (e.g. "https://api.groq.com/openai/v1") */
  baseUrl: string;
  /** Whether this provider requires an API key */
  requiresApiKey: boolean;
  /** True for built-in providers, false for user-added custom ones */
  isBuiltIn: boolean;
  /** Optional auth customization (for Azure, OpenRouter, etc.) */
  auth?: ProviderAuthConfig;
  /** Optional: known model id prefixes for this provider (used for UI hints) */
  modelPrefixes?: string[];
}

/** Built-in providers — immutable, shipped with the app. */
export const BUILTIN_PROVIDERS: ReadonlyArray<ProviderConfig> = [
  {
    id: "cloud",
    label: "Ollama Cloud",
    baseUrl: "https://ollama.com/v1",
    requiresApiKey: true,
    isBuiltIn: true,
    modelPrefixes: ["qwen", "gpt-oss", "deepseek", "kimi", "gemma", "nemotron", "llama"],
  },
  {
    id: "local",
    label: "Local Ollama",
    baseUrl: "http://localhost:11434/v1",
    requiresApiKey: false,
    isBuiltIn: true,
    modelPrefixes: ["llama", "qwen", "mistral", "codellama", "phi", "gemma"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    isBuiltIn: true,
    auth: {
      extraHeaders: {
        "HTTP-Referer": "https://notiq.app",
        "X-Title": "Notiq",
      },
    },
    modelPrefixes: ["openrouter/", "anthropic/", "google/", "meta-llama/", "mistralai/"],
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    requiresApiKey: true,
    isBuiltIn: true,
    modelPrefixes: ["nvidia/", "meta/llama", "mistralai/", "google/gemma"],
  },
] as const;

/** Storage key for custom providers in localStorage */
export const CUSTOM_PROVIDERS_STORAGE_KEY = "customProviders";

/** Registry class — manages built-in + custom providers */
export class ProviderRegistry {
  private providers = new Map<string, ProviderConfig>();
  public customProviders: ProviderConfig[] = [];

  constructor() {
    // Register built-ins
    for (const p of BUILTIN_PROVIDERS) {
      this.providers.set(p.id, p);
    }
    // Load custom from localStorage
    this.loadCustom();
  }

  /** Load custom providers from localStorage */
  private loadCustom(): void {
    try {
      const stored = localStorage.getItem(CUSTOM_PROVIDERS_STORAGE_KEY);
      if (stored) {
        this.customProviders = JSON.parse(stored);
        for (const p of this.customProviders) {
          this.providers.set(p.id, p);
        }
      }
    } catch {
      this.customProviders = [];
    }
  }

  /** Save custom providers to localStorage */
  saveCustom(): void {
    localStorage.setItem(CUSTOM_PROVIDERS_STORAGE_KEY, JSON.stringify(this.customProviders));
  }

  /** Replace the whole custom list (what Settings saves) and rebuild the lookup, so a new provider works at once. */
  syncCustom(list: ProviderConfig[]): void {
    for (const p of this.customProviders) this.providers.delete(p.id);
    this.customProviders = list;
    for (const p of list) this.providers.set(p.id, p);
    this.saveCustom();
  }

  /** Get a provider by ID (built-in or custom) */
  get(id: string): ProviderConfig | undefined {
    return this.providers.get(id);
  }

  /** Get all providers as array */
  getAll(): ProviderConfig[] {
    return Array.from(this.providers.values());
  }

  /** Get only built-in providers */
  getBuiltIn(): readonly ProviderConfig[] {
    return BUILTIN_PROVIDERS;
  }

  /** Get only custom providers */
  getCustom(): ProviderConfig[] {
    return [...this.customProviders];
  }

  /** Check if a provider ID exists */
  has(id: string): boolean {
    return this.providers.has(id);
  }

  /** Check if a provider is built-in */
  isBuiltIn(id: string): boolean {
    const p = this.providers.get(id);
    return p?.isBuiltIn ?? false;
  }

  /** Check if a provider is custom */
  isCustom(id: string): boolean {
    const p = this.providers.get(id);
    return p?.isBuiltIn === false;
  }

  /** Add a new custom provider */
  addCustom(config: Omit<ProviderConfig, "isBuiltIn">): ProviderConfig {
    const id = config.id.startsWith("custom-") ? config.id : `custom-${config.id}`;
    const provider: ProviderConfig = { ...config, id, isBuiltIn: false };

    // Validate base URL
    validateBaseUrl(provider.baseUrl);

    // Check for duplicate ID
    if (this.providers.has(id)) {
      throw new Error(`Provider with id "${id}" already exists`);
    }

    this.providers.set(id, provider);
    this.customProviders.push(provider);
    this.saveCustom();
    return provider;
  }

  /** Update an existing custom provider */
  updateCustom(id: string, updates: Partial<Omit<ProviderConfig, "id" | "isBuiltIn">>): ProviderConfig | null {
    const existing = this.providers.get(id);
    if (!existing || existing.isBuiltIn) return null;

    const updated: ProviderConfig = { ...existing, ...updates };
    validateBaseUrl(updated.baseUrl);

    this.providers.set(id, updated);
    this.customProviders = this.customProviders.map((p) => (p.id === id ? updated : p));
    this.saveCustom();
    return updated;
  }

  /** Delete a custom provider */
  deleteCustom(id: string): boolean {
    const existing = this.providers.get(id);
    if (!existing || existing.isBuiltIn) return false;

    this.providers.delete(id);
    this.customProviders = this.customProviders.filter((p) => p.id !== id);
    this.saveCustom();
    return true;
  }

  /** Get keyring account name for a provider (used by Rust backend) */
  getKeyringAccount(id: string): string {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`Unknown provider: ${id}`);

    if (provider.isBuiltIn) {
      // Built-in providers use fixed account names
      switch (id) {
        case "cloud":
          return "api-key";
        case "openrouter":
          return "openrouter-api-key";
        case "nvidia":
          return "nvidia-api-key";
        default:
          return "api-key"; // local has no key
      }
    }
    // Custom providers: custom-{id}-api-key
    return `custom-${id}-api-key`;
  }

  /** Get all provider IDs (for UI dropdowns) */
  getAllIds(): string[] {
    return Array.from(this.providers.keys());
  }

  /** Get provider IDs that require API key */
  getRequiringKeyIds(): string[] {
    return this.getAll().filter((p) => p.requiresApiKey).map((p) => p.id);
  }

  /** Normalize a provider ID for use as AIProvider type */
  normalizeId(id: string): AIProvider {
    // For built-ins, return as-is. For custom, the type system treats them as string.
    // The AIProvider type in types/index.ts will need to be `string` or we cast.
    return id as AIProvider;
  }
}

/** Singleton instance */
export const providerRegistry = new ProviderRegistry();

/** Validate base URL — mirrors Rust's validate_base_url */
export function validateBaseUrl(baseUrl: string): void {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Base URL cannot be empty");

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format");
  }

  const host = parsed.hostname;
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(host);

  if (parsed.protocol === "https:") {
    return; // OK
  }
  if (parsed.protocol === "http:" && isLoopback) {
    return; // OK for local development
  }
  if (parsed.protocol === "http:") {
    throw new Error("Plain HTTP is only allowed for localhost — use HTTPS for remote servers");
  }
  throw new Error(`Unsupported protocol: ${parsed.protocol}`);
}

/** Helper to create a custom provider config with sanitized ID */
export function createCustomProviderConfig(input: {
  name: string;
  baseUrl: string;
  requiresApiKey: boolean;
  auth?: ProviderAuthConfig;
}): ProviderConfig {
  // Generate ID from name: lowercase, alphanumeric + dash only
  const sanitized = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const id = `custom-${sanitized}`;

  return {
    id,
    label: input.name,
    baseUrl: input.baseUrl.replace(/\/+$/, ""),
    requiresApiKey: input.requiresApiKey,
    isBuiltIn: false,
    auth: input.auth,
  };
}