import { log } from '../core/logger';

const DEFAULT_HOST = 'http://127.0.0.1:11434';

export interface OllamaStatus {
  enabled: boolean;
  available: boolean;
  host: string;
  chatModel: string;
  embedModel: string;
}

function host() {
  return (process.env.OLLAMA_HOST || DEFAULT_HOST).replace(/\/$/, '');
}

export function chatModel() {
  return process.env.OLLAMA_MODEL || 'llama3';
}

export function embedModel() {
  return process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text';
}

export function ollamaDisabled() {
  return process.env.ASSISTANT_DISABLE_OLLAMA === '1';
}

async function ollamaFetch(path: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${host()}${path}`, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function ollamaStatus(): Promise<OllamaStatus> {
  const status: OllamaStatus = {
    enabled: !ollamaDisabled(),
    available: false,
    host: host(),
    chatModel: chatModel(),
    embedModel: embedModel(),
  };
  if (!status.enabled) return status;
  try {
    const res = await ollamaFetch('/api/tags', { method: 'GET' }, 2500);
    status.available = res.ok;
  } catch (err) {
    log.warn('ollama unavailable', { err: String(err) });
  }
  return status;
}

export async function embedTexts(texts: string[]): Promise<number[][] | null> {
  if (!texts.length || ollamaDisabled()) return null;
  try {
    const res = await ollamaFetch(
      '/api/embed',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: embedModel(), input: texts }),
      },
      20000,
    );
    if (res.ok) {
      const body = (await res.json()) as { embeddings?: number[][] };
      if (body.embeddings?.length === texts.length) return body.embeddings;
    }
  } catch (err) {
    log.warn('ollama embed failed', { err: String(err) });
  }

  const vectors: number[][] = [];
  for (const text of texts) {
    try {
      const res = await ollamaFetch(
        '/api/embeddings',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: embedModel(), prompt: text }),
        },
        15000,
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { embedding?: number[] };
      if (!body.embedding?.length) return null;
      vectors.push(body.embedding);
    } catch (err) {
      log.warn('ollama embeddings fallback failed', { err: String(err) });
      return null;
    }
  }
  return vectors;
}

export async function chatWithOllama(system: string, user: string): Promise<string | null> {
  if (ollamaDisabled()) return null;
  try {
    const res = await ollamaFetch(
      '/api/chat',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: chatModel(),
          stream: false,
          options: { temperature: 0.2, num_predict: 700 },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      },
      120000,
    );
    if (!res.ok) {
      log.warn('ollama chat failed', { status: res.status });
      return null;
    }
    const body = (await res.json()) as { message?: { content?: string } };
    return body.message?.content?.trim() || null;
  } catch (err) {
    log.warn('ollama chat error', { err: String(err) });
    return null;
  }
}
