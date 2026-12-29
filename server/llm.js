// Provider-agnostic LLM client. Supports:
//  - "openai"    : any OpenAI-compatible Chat Completions API (OpenAI, OpenRouter, Groq,
//                  DeepSeek, Together, Mistral, xAI, self-hosted vLLM / Ollama / LM Studio...)
//  - "gemini"    : Google Gemini (Generative Language API)
//  - "anthropic" : Anthropic Claude (Messages API)

const DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1',
};

function trimSlash(s) {
  return String(s || '').replace(/\/+$/, '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseRetryMs(res, text, attempt) {
  const header = Number(res.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) {
    return Math.min(Math.ceil(header * 1000) + 500, 35000);
  }
  const m = String(text || '').match(/try again in\s+([\d.]+)\s*(ms|s)/i);
  if (m) {
    const val = Number(m[1]);
    const ms = m[2].toLowerCase() === 'ms' ? val : val * 1000;
    if (Number.isFinite(ms) && ms > 0) {
      return Math.min(Math.ceil(ms) + 800, 35000);
    }
  }
  return Math.min(2500 * (attempt + 1), 15000);
}

async function postJson(url, headers, body, timeoutMs = 45000, maxRetries = 1) {
  const maxAttempts = maxRetries + 2; // allow extra wait+retry specifically for 429 TPM limits
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        if (res.status === 429 && attempt < maxAttempts - 1) {
          await sleep(parseRetryMs(res, text, attempt));
          continue;
        }
        const retryable = [502, 503, 504].includes(res.status);
        if (retryable && attempt < maxRetries) {
          await sleep(2000 * (attempt + 1));
          continue;
        }
        throw new Error(`AI provider HTTP ${res.status}: ${text.slice(0, 600)}`);
      }
      return JSON.parse(text);
    } catch (e) {
      if (e.name === 'AbortError') {
        if (attempt < maxRetries) {
          await sleep(1500);
          continue;
        }
        throw new Error('AI provider timed out');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Extract the first JSON object/array from a model reply. */
function parseJsonLoose(text) {
  if (!text) throw new Error('AI returned an empty response');
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    const start = t.search(/[[{]/);
    if (start >= 0) {
      const open = t[start];
      const close = open === '{' ? '}' : ']';
      const end = t.lastIndexOf(close);
      if (end > start) return JSON.parse(t.slice(start, end + 1));
    }
    throw new Error('AI response was not valid JSON: ' + t.slice(0, 300));
  }
}

/**
 * @param {object} cfg  { provider, baseUrl, model, apiKey, temperature }
 * @param {object} req  { system, user, imageBase64?, json? }
 * @returns {Promise<string>} raw text
 */
async function complete(cfg, { system, user, imageBase64, json = true, maxTokens = 4096 }) {
  const provider = cfg.provider || 'openai';
  const baseUrl = trimSlash(cfg.baseUrl || DEFAULT_BASE_URLS[provider]);
  const model = cfg.model;
  const temperature = typeof cfg.temperature === 'number' ? cfg.temperature : 0.2;
  if (!model) throw new Error('No AI model configured. Open Settings and choose a model.');

  if (provider === 'gemini') {
    if (!cfg.apiKey) throw new Error('Missing Gemini API key');
    const parts = [{ text: user }];
    if (imageBase64) parts.push({ inlineData: { mimeType: 'image/jpeg', data: imageBase64 } });
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
    };
    const data = await postJson(
      `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': cfg.apiKey },
      body
    );
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    if (!text) throw new Error('Gemini returned no content: ' + JSON.stringify(data).slice(0, 300));
    return text;
  }

  if (provider === 'anthropic') {
    if (!cfg.apiKey) throw new Error('Missing Anthropic API key');
    const content = [];
    if (imageBase64) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } });
    content.push({ type: 'text', text: user + (json ? '\n\nRespond with JSON only.' : '') });
    const data = await postJson(
      `${baseUrl}/messages`,
      { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
      { model, system, max_tokens: maxTokens, temperature, messages: [{ role: 'user', content }] }
    );
    return (data.content || []).map((c) => c.text || '').join('');
  }

  // OpenAI-compatible
  const headers = cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {};
  const userContent = imageBase64
    ? [
        { type: 'text', text: user },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
      ]
    : user;
  const body = {
    model,
    temperature,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
  };
  let data;
  try {
    data = await postJson(`${baseUrl}/chat/completions`, headers, json ? { ...body, response_format: { type: 'json_object' } } : body);
  } catch (e) {
    // Some compatible servers reject response_format or image content arrays on text-only models.
    const msg = String(e.message || '');
    const isVisionRejected = Boolean(imageBase64) && /content must be a string|image|vision|multimodal/i.test(msg);
    if (isVisionRejected) {
      const textOnlyBody = {
        ...body,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      };
      try {
        data = await postJson(
          `${baseUrl}/chat/completions`,
          headers,
          json ? { ...textOnlyBody, response_format: { type: 'json_object' } } : textOnlyBody
        );
      } catch (e2) {
        if (json && /response_format|json_object|400/i.test(e2.message)) {
          data = await postJson(`${baseUrl}/chat/completions`, headers, textOnlyBody);
        } else {
          throw e2;
        }
      }
    } else if (json && /response_format|json_object|400/i.test(msg)) {
      data = await postJson(`${baseUrl}/chat/completions`, headers, body);
    } else {
      throw e;
    }
  }
  const text = data.choices?.[0]?.message?.content;
  if (Array.isArray(text)) return text.map((p) => p.text || '').join('');
  return text || '';
}

async function completeJson(cfg, req) {
  const text = await complete(cfg, { ...req, json: true });
  return parseJsonLoose(text);
}

module.exports = { complete, completeJson, parseJsonLoose, DEFAULT_BASE_URLS };
