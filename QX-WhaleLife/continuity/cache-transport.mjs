/** 受控付费缓存实测的 DeepSeek 传输层与预算签名门禁；禁止端点覆盖与自动重试，依赖 cache.mjs 计算命中指标。 */
// No endpoint override or automatic retries. A caller can exercise wire handling
// against a local stub without granting the caller real billing credentials.
import { cacheMetrics } from './cache.mjs';

const PROVIDER = Object.freeze({
  name: 'deepseek',
  base_url: 'https://api.deepseek.com',
});
const ENDPOINT = `${PROVIDER.base_url}/chat/completions`
const MAX_BYTES = 16_384;
const priceLimit = Object.freeze({
  'deepseek-flash': [2, 8],
  'deepseek-v4-pro': [9, 27],
});

export const COUNT = { A: 7, B: 5, C: 16, D: 6, all: 34 };
export const TARIFF = '2026-12-15';

function need(condition, reason) {
  if (!condition) {
    throw Error(reason);
  }
}

export function guard(request, stage = 'reply') {
  const isCompress = stage === 'compress';
  const approvedKeys = [
    'messages',
    'model',
    'thinking',
    'temperature',
    'stream',
    'stream_options',
    'max_tokens',
    ...(isCompress ? ['response_format'] : ['tools', 'tool_choice']),
  ];
  const hasOnlyApprovedKeys = request != null &&
    Object.keys(request).every((key) => approvedKeys.includes(key));
  need(hasOnlyApprovedKeys, 'unsafe-options');
  need(Object.hasOwn(priceLimit, request.model), 'unsafe-options');
  need(request.max_tokens === (isCompress ? 512 : 192), 'unsafe-options');
  need(request.temperature === 0.6, 'unsafe-options');
  need(request.stream === true, 'unsafe-options');
  need(request.stream_options?.include_usage === true, 'unsafe-options');
  need(request.thinking?.type === 'disabled', 'unsafe-options');
  need(!isCompress || request.response_format?.type === 'json_object', 'unsafe-options');

  const messages = request.messages;
  const validMessages = Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length < 60 &&
    messages.at(-1).role === 'user' &&
    messages.every((message) =>
      ['system', 'user', 'assistant'].includes(message.role) &&
      typeof message.content === 'string' &&
      Object.keys(message).every((key) => ['role', 'content'].includes(key)));
  need(validMessages, 'nontext-request');

  const tools = request.tools;
  const validTools = !tools || (
    Array.isArray(tools) &&
    tools.length <= 4 &&
    request.tool_choice === 'none' &&
    tools.every((tool) =>
      tool.type === 'function' &&
      ['peek_garden', 'read_shelf', 'list_swatches', 'list_stamps'].includes(tool.function?.name))
  );
  need(validTools, 'unsupported-tool');

  const payload = JSON.stringify(request);
  need(Buffer.byteLength(payload) <= MAX_BYTES, 'body-cap');
  return payload;
}

// Fixed bytes/attempt counts are enforceable. This deliberately conservative
// reservation is only a tariff check, never a promise about a provider invoice.
export function reservation(request) {
  const [inputPrice, outputPrice] = priceLimit[request.model];
  return (MAX_BYTES + 4096) * inputPrice + request.max_tokens * outputPrice;
}

export function validateStudy(rows, suite) {
  need(Object.hasOwn(COUNT, suite) && rows.length === COUNT[suite], 'wrong-number-of-attempts');
  const seenIds = new Set();
  for (const { arm, request, round, step } of rows) {
    const rowId = `${arm}:${round ?? step ?? 'reply'}`
    const validArm = /^(?:A[0-5]|B[1-5]|C[1-4]|D[1-6])$/.test(arm) &&
      (suite === 'all' || arm.startsWith(suite)) &&
      !seenIds.has(rowId) &&
      (arm[0] !== 'C' || [1, 2, 3, 4].includes(round)) &&
      (!step || (step === 'compress' && arm === 'A1')) &&
      (arm === 'D6'
        ? request.model === 'deepseek-v4-pro'
        : request.model === 'deepseek-flash');
    need(validArm, 'wrong-arm');
    seenIds.add(rowId);
    guard(request, step);
  }
  return rows.reduce((total, row) => total + reservation(row.request), 0);
}

export function paidPermission(offered, required, signature, key) {
  need(
    signature === 'I_ACCEPT_DEEPSEEK_CHARGES' &&
      typeof offered === 'string' &&
      /^(?:[01](?:\.\d{1,6})?|2(?:\.0{1,6})?)$/u.test(offered) &&
      Math.round(Number(offered) * 1_000_000) >= required,
    'explicit-budget-required',
  );
  need(
    typeof key === 'string' && /^[\x21-\x7e]{12,256}$/u.test(key),
    'credential-required',
  );
}

export async function readStream(response, clock = () => performance.now()) {
  need(
    response.ok &&
      response.body &&
      /^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''),
    'provider-response',
  );

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let pending = '';
  let totalBytes = 0;
  let firstMs;
  let finishReason;
  let usage;
  let done = false;

  const takeLine = (line) => {
    if (!line.startsWith('data:')) {
      return;
    }
    const data = line.slice(5).trim();
    if (!data) {
      return;
    }
    need(!done, 'data-after-done');
    if (data === '[DONE]') {
      done = true;
      return;
    }

    const value = JSON.parse(data);
    need(
      value &&
        !value.error &&
        Array.isArray(value.choices) &&
        value.choices.length <= 1,
      'stream-error',
    );
    if (value.usage != null) {
      usage = value.usage;
    }
    const choice = value.choices[0];
    if (!choice) {
      return;
    }
    need(
      !finishReason && (!Object.hasOwn(choice, 'index') || choice.index === 0),
      'unexpected-choice',
    );
    const delta = choice.delta;
    need(
      !delta?.tool_calls?.length && !delta?.reasoning_content && !delta?.function_call,
      'unexpected-tool-or-thinking',
    );
    if (delta?.content != null) {
      need(typeof delta.content === 'string', 'invalid-text');
      if (delta.content) {
        firstMs ??= clock();
      }
      text += delta.content;
    }
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
  };

  for await (const bytes of response.body) {
    totalBytes += bytes.byteLength;
    need(totalBytes <= 262144, 'response-too-large');
    pending += decoder.decode(bytes, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      takeLine(line.trim());
    }
  }

  pending += decoder.decode();
  if (pending.trim()) {
    takeLine(pending.trim());
  }

  need(
    done && text.trim() && text.length <= 8192 && finishReason === 'stop',
    'incomplete-answer',
  );
  return { usage, text, firstMs };
}

export async function paidTurn(request, step, key, transport = globalThis.fetch) {
  const body = guard(request, step);
  const startMs = performance.now();
  const at = Date.now();
  const response = await transport(ENDPOINT, {
    method: 'POST',
    body,
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(45_000),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${key}`
    },
  });
  const { text, usage, firstMs } = await readStream(response);
  // 阻断模型或上游响应回显 API 密钥，防止凭据意外落入测试报告或日志。
  need(!text.includes(key), 'secret-reflection');
  const metrics = cacheMetrics(usage, {
    provider: { ...PROVIDER, model: request.model },
    at,
    startMs,
    firstMs,
    firstVisibleMs: firstMs,
    endMs: performance.now(),
  });
  need(
    metrics.prompt_tokens > 0 &&
      metrics.prompt_tokens <= MAX_BYTES + 4096 &&
      metrics.completion_tokens > 0 &&
      metrics.completion_tokens <= request.max_tokens &&
      metrics.cache_basis !== 'inconsistent',
    'unknown-or-inconsistent-usage',
  );
  if (metrics.reported_cost) {
    const cost = metrics.reported_cost;
    need(
      cost.currency === 'CNY' &&
        (cost.total ?? ((cost.input ?? 0) + (cost.output ?? 0))) <= reservation(request) / 1_000_000,
      'unverified-charge',
    );
  }
  return { text, metrics, at: new Date(at).toISOString() };
}
