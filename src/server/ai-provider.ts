/**
 * 自托管模型服务客户端（ADR-011）：只调用负责人控制的 OpenAI 兼容接口 `POST {AI_BASE_URL}/chat/completions`
 * （vLLM、Ollama、llama.cpp server 等）。
 * - 配置只来自服务器环境变量：AI_BASE_URL、AI_MODEL（都必填，没有默认值）与可选的 AI_API_KEY。
 * - 已知的公共模型服务地址一律拒绝，视为未配置；地址中不能带账号密码；只允许 http/https。
 * - 密钥不出现在日志、异常信息与返回值中；模型服务的错误内容不透传给调用方。
 * Self-hosted model service client (ADR-011): only calls an owner-controlled OpenAI-compatible endpoint. Config comes
 * from server env only (AI_BASE_URL and AI_MODEL required, no defaults; optional AI_API_KEY). Known public model
 * services are refused and treated as unconfigured; URLs must be http/https without credentials. The key never appears
 * in logs, errors or results, and upstream error bodies are not passed on.
 */

/** 已知的公共模型服务主机（拒绝）/ known public model service hosts (refused) */
export const PUBLIC_AI_HOSTS: readonly string[] = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'api.mistral.ai',
  'api.deepseek.com',
  'api.groq.com',
  'api.together.xyz',
  'openrouter.ai',
  'api.cohere.ai',
  'api.cohere.com',
  'api.x.ai',
  'api.perplexity.ai',
  'api.fireworks.ai',
  'dashscope.aliyuncs.com',
  'api.moonshot.cn',
  'open.bigmodel.cn',
  'qianfan.baidubce.com',
  'api.siliconflow.cn',
  'api.lingyiwanwu.com',
  'api.baichuan-ai.com',
  'api.minimax.chat',
];
/** 公共云模型服务的主机后缀（拒绝）/ public cloud model service host suffixes (refused) */
const PUBLIC_AI_SUFFIXES: readonly string[] = ['.openai.azure.com', '.cognitiveservices.azure.com', '.volces.com', '.amazonaws.com', '.googleapis.com'];

/** 模型服务配置 / model service configuration */
export interface AiConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

/**
 * 主机是否为已知的公共模型服务。
 * Whether a host is a known public model service.
 */
export function isPublicAiHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return PUBLIC_AI_HOSTS.includes(h) || PUBLIC_AI_SUFFIXES.some((s) => h.endsWith(s));
}

/**
 * 读取模型服务配置；未配置、地址不合法或为公共服务时返回 null。
 * Read the model service configuration; null when unset, malformed or a public service.
 */
export function aiConfig(env: Record<string, string | undefined> = process.env): AiConfig | null {
  const base = env.AI_BASE_URL?.trim();
  const model = env.AI_MODEL?.trim();
  if (!base || !model || model.length > 100) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
  if (isPublicAiHost(url.hostname)) return null;
  return { baseUrl: url.toString().replace(/\/+$/, ''), model, apiKey: env.AI_API_KEY?.trim() || null };
}

/** 对话消息 / chat message */
export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

/** 生成结果 / completion result */
export interface Completion {
  text: string;
  promptTokens: number | null;
  completionTokens: number | null;
}

/** 模型服务调用失败（不含上游内容）/ model service failure (no upstream content) */
export class AiProviderError extends Error {
  constructor(public readonly reason: 'timeout' | 'http' | 'invalid_response' | 'network') {
    super(`AI provider failed: ${reason}`);
  }
}

/** 响应体上限（字节）/ response body cap (bytes) */
const MAX_RESPONSE_BYTES = 1_000_000;
/** 生成文本上限（字符）/ output text cap (characters) */
export const MAX_OUTPUT_CHARS = 4000;

/**
 * 调用模型服务生成回复。
 * Call the model service for a completion.
 * @throws AiProviderError 超时、非 2xx、网络错误或响应格式不对 / timeout, non-2xx, network error or bad response
 */
export async function chatComplete(cfg: AiConfig, messages: ChatMessage[], opts: { maxTokens: number; timeoutMs: number }): Promise<Completion> {
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({ model: cfg.model, messages, max_tokens: opts.maxTokens, temperature: 0.2, stream: false }),
      signal: AbortSignal.timeout(opts.timeoutMs),
      redirect: 'error',
    });
  } catch (err) {
    throw new AiProviderError((err as Error).name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!res.ok) throw new AiProviderError('http');
  const raw = await res.text().catch(() => '');
  if (!raw || raw.length > MAX_RESPONSE_BYTES) throw new AiProviderError('invalid_response');
  let body: { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AiProviderError('invalid_response');
  }
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new AiProviderError('invalid_response');
  const tokens = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  // 推理模型可能输出 <think> 段，去掉后再返回 / reasoning models may emit <think> blocks; drop them
  const clean = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!clean) throw new AiProviderError('invalid_response');
  return { text: clean.slice(0, MAX_OUTPUT_CHARS), promptTokens: tokens(body.usage?.prompt_tokens), completionTokens: tokens(body.usage?.completion_tokens) };
}
