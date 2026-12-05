import OpenAI from 'openai';

export function modelBaseURL(value: string) {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
  url.hash = '';
  return url.href;
}

export function modelClient(baseURL: string, apiKey: string, timeout: number) {
  return new OpenAI({ baseURL, apiKey, timeout, maxRetries: 0, fetchOptions: { redirect: 'error' }, logLevel: 'off' });
}

export function retryAfterSeconds(header: string | null | undefined) {
  const value = header?.trim();
  if (!value) return;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  if (seconds > 0) return Math.min(seconds, 2_147_483_647);
}

export type ModelSettings = { baseURL: string; apiKey: string; model: string; timeout: number; provider: string; provider_id: string };

export function chatErrorCode(error: unknown) {
  if (error instanceof OpenAI.APIError) {
    if (error.code === 'context_length_exceeded' || (error.status === 400
      && /\b(?:context (?:length|window)|input (?:length|tokens))\b/i.test(error.message)
      && /\b(?:max(?:imum)?|limit|exceed(?:s|ed)?|too (?:long|large)|longer than|at most)\b/i.test(error.message))) {
      return 'ai_context_exceeded';
    }
    if (error.status === 401 || error.status === 403) return 'ai_auth_failed';
    if (error.status === 429) return 'ai_rate_limited';
    if (error.status === 408) return 'ai_timeout';
    if (error.status !== undefined) return error.status >= 500 ? 'ai_provider_error' : 'ai_http_error';
  }
  return error instanceof OpenAI.APIConnectionTimeoutError ? 'ai_timeout' : 'ai_call_failed';
}
