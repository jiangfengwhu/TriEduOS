export interface WorkersAIBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface Env {
  // Cloudflare bindings
  DB?: D1Database;
  STORAGE?: R2Bucket;
  AI?: WorkersAIBinding;
  ASSETS?: Fetcher;

  // App configuration
  APP_ENV?: string;
  APP_DOMAIN?: string;
  DEFAULT_LOCALE?: string;

  // AI provider configuration
  AI_DEFAULT_PROVIDER?: string;
  WORKERS_AI_MODEL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  CUSTOM_AI_API_KEY?: string;
  CUSTOM_AI_BASE_URL?: string;
  CUSTOM_AI_MODEL?: string;

  // Email delivery configuration (password recovery)
  EMAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_BASE_URL?: string;
}
