/**
 * Built-in default and suggested model IDs per AI provider.
 *
 * Kept in shared/lib so server/utils/ai-sdk.ts (model resolution) and
 * app/components/admin/settings/AiTab.vue (placeholders + datalist suggestions)
 * always agree on the defaults.
 */

export type ConfigurableAiProvider = 'workers-ai' | 'openai' | 'anthropic' | 'gemini' | 'deepseek'

export interface ProviderModelDefaults {
  fast: string
  smart: string
  suggestions: {
    fast: readonly string[]
    smart: readonly string[]
  }
}

export const AI_PROVIDER_MODELS: Record<ConfigurableAiProvider, ProviderModelDefaults> = {
  'workers-ai': {
    fast: '@cf/zai-org/glm-4.7-flash',
    smart: '@cf/qwen/qwen3.8-27b',
    suggestions: {
      fast: ['@cf/zai-org/glm-4.7-flash', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'],
      smart: ['@cf/qwen/qwen3.8-27b', '@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    },
  },
  openai: {
    fast: 'gpt-6-luna',
    smart: 'gpt-6.1-sol',
    suggestions: {
      fast: ['gpt-6-luna', 'gpt-5-mini', 'gpt-4o-mini'],
      smart: ['gpt-6.1-sol', 'gpt-5', 'gpt-4o'],
    },
  },
  anthropic: {
    fast: 'claude-haiku-5-5',
    smart: 'claude-sonnet-5-5',
    suggestions: {
      fast: ['claude-haiku-5-5', 'claude-haiku-4-5-20251001'],
      smart: ['claude-sonnet-5-5', 'claude-sonnet-4-5-20250929', 'claude-opus-4-1-20250805'],
    },
  },
  gemini: {
    fast: 'gemini-3.8-flash',
    smart: 'gemini-3.1-pro-preview',
    suggestions: {
      fast: ['gemini-3.8-flash', 'gemini-2.5-flash'],
      smart: ['gemini-3.1-pro-preview', 'gemini-2.5-pro'],
    },
  },
  deepseek: {
    fast: 'deepseek-chat',
    smart: 'deepseek-chat',
    suggestions: {
      fast: ['deepseek-chat'],
      smart: ['deepseek-chat', 'deepseek-reasoner'],
    },
  },
}
