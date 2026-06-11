const stripTrailingSlash = (value = '') => value.replace(/\/+$/g, '');

export const getLlmConfig = () => {
  const llmBaseUrl = process.env.LLM_BASE_URL;
  const llmApiKey = process.env.LLM_API_KEY;
  const llmModel = process.env.LLM_MODEL;
  const llmProvider = (process.env.LLM_PROVIDER || '').toLowerCase();
  const llmApiStyle = (process.env.LLM_API_STYLE || 'openai').toLowerCase();

  if (llmBaseUrl || llmApiKey || llmModel || llmProvider === 'litellm') {
    if (!llmBaseUrl || !llmApiKey || !llmModel) return null;
    return {
      provider: 'litellm',
      apiStyle: llmApiStyle === 'anthropic' ? 'anthropic' : 'openai',
      baseUrl: stripTrailingSlash(llmBaseUrl),
      apiKey: llmApiKey,
      model: llmModel
    };
  }

  const anthropicApiKey = process.env.ANTHROPIC_API_KEY;
  if (!anthropicApiKey) return null;

  return {
    provider: 'anthropic',
    apiStyle: 'anthropic',
    baseUrl: stripTrailingSlash(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'),
    apiKey: anthropicApiKey,
    model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest'
  };
};

export const extractOpenAiStyleText = (payload) => {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const joined = content
      .map((item) => (typeof item === 'string' ? item : item?.text || ''))
      .join(' ')
      .trim();
    return joined || null;
  }
  return null;
};

export const callLlm = async ({ system, prompt, maxTokens = 700, temperature = 0.2 }) => {
  const llmConfig = getLlmConfig();
  if (!llmConfig) return null;

  let response;
  if (llmConfig.apiStyle === 'openai') {
    response = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llmConfig.apiKey}`
      },
      body: JSON.stringify({
        model: llmConfig.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`LLM request failed with status ${response.status}`);
    }

    const payload = await response.json();
    return extractOpenAiStyleText(payload);
  }

  response = await fetch(`${llmConfig.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': llmConfig.apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: llmConfig.model,
      max_tokens: maxTokens,
      system,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(`LLM request failed with status ${response.status}`);
  }

  const payload = await response.json();
  const text = payload?.content?.map((entry) => entry?.text || '').join(' ').trim();
  return text || null;
};
