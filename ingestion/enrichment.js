import { callLlm } from './llm.js';

const SYSTEM_PROMPT = [
  'You are an internal analyst for an audio innovation radar.',
  'Your job is to evaluate whether a source item is actually about novel audio-led advertising, branded content, or campaign craft.',
  'Novelty is the gate. Client relevance is not part of this task.',
  'Be strict: many articles mention audio, music, AI, or creators without containing a meaningful audio-advertising innovation.',
  'Respond with JSON only. No markdown fences.'
].join(' ');

const AUDIO_MECHANIC_HINTS = {
  'voice-notes-whatsapp': 'voice notes / messaging',
  'dynamic-contextual-audio': 'dynamic contextual audio',
  'sonic-branding-as-content': 'sonic branding',
  'asmr-sensory': 'ASMR / immersive sound',
  'empathy-accessibility': 'accessibility / sensory utility',
  'music-collabs': 'music collaboration',
  'participatory-hotline': 'participatory hotline',
  'alternate-audio-editions': 'alternate audio edit',
  'audio-hijack': 'audio takeover',
  'audio-physical-proxy': 'sound simulating physical experience',
  'data-driven-personalization': 'personalized audio'
};

const slugify = (value = '') => value
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/(^-|-$)+/g, '')
  .slice(0, 80);

const buildCampaignKey = (brand, campaignName) => {
  const brandKey = slugify(brand || 'unknown-brand');
  const campaignKey = slugify(campaignName || 'unknown-campaign');
  return `${brandKey}__${campaignKey}`;
};

const parseJson = (text) => {
  if (!text) return null;
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
};

const inferAudioMechanic = (patternIds = []) => {
  for (const patternId of patternIds) {
    if (AUDIO_MECHANIC_HINTS[patternId]) {
      return AUDIO_MECHANIC_HINTS[patternId];
    }
  }
  return 'audio-led campaign execution';
};

const clampNovelty = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(5, Math.round(number)));
};

const fallbackEnrichment = ({ item, scoring, patternIds }) => {
  const noveltyScore = scoring.total >= 28 ? 3 : scoring.total >= 22 ? 2 : 1;
  const audioMechanic = inferAudioMechanic(patternIds);
  const campaignName = item.normalizedName || item.title;
  const brand = item.publisher || 'Unknown';
  return {
    should_queue: noveltyScore >= 3,
    is_audio_advertising: true,
    novelty_score: noveltyScore,
    campaign_name: campaignName,
    campaign_key: buildCampaignKey(brand, campaignName),
    brand,
    agency: null,
    audio_mechanic: audioMechanic,
    summary: item.description || item.title,
    novelty_reason: `Heuristic fallback: this item appears audio-led and scored ${scoring.total}/50 in discovery, but it still needs human review.`,
    matched_pattern_ids: patternIds,
    confidence: 'low',
    enrichment_method: 'heuristic'
  };
};

const buildPrompt = ({ item, scoring, patternIds }) => JSON.stringify({
  task: 'Evaluate if this is a novel audio-led advertising or branded campaign signal worth saving to an internal inspiration library.',
  novelty_rubric: {
    5: 'genuinely new audio mechanic or breakthrough use of audio in marketing',
    4: 'fresh application of a known audio mechanic in a campaign context',
    3: 'solid, strategically useful audio-led campaign execution worth saving',
    2: 'audio-adjacent or mildly interesting but probably not worth saving',
    1: 'weak signal / not really an audio innovation example',
    0: 'not about audio-led advertising or branded content at all'
  },
  output_schema: {
    should_queue: 'boolean',
    is_audio_advertising: 'boolean',
    novelty_score: 'integer 0-5',
    campaign_name: 'string',
    campaign_key: 'string brand__campaign-name style',
    brand: 'string or null',
    agency: 'string or null',
    audio_mechanic: 'short string',
    summary: '2 sentence summary focused on the actual campaign or innovation mechanic',
    novelty_reason: '1-2 sentence explanation of why this is or is not worth keeping',
    matched_pattern_ids: 'array of pattern ids from the provided hints that actually fit, or empty array',
    confidence: 'high | medium | low'
  },
  source_item: {
    source: item.publisher,
    source_type: item.sourceType,
    title: item.title,
    url: item.url,
    description: item.description,
    heuristic_discovery_score: scoring.total,
    heuristic_pattern_hints: patternIds
  },
  rules: [
    'If this is about juries, executives, earnings, hiring, or general product news rather than a campaign, set novelty_score to 0-2 and should_queue false.',
    'If audio is peripheral rather than central to the campaign mechanic, set novelty_score to 0-2 and should_queue false.',
    'Use should_queue true only for novelty_score >= 3 and clear audio-led campaign relevance.',
    'Do not invent facts not supported by the item text.'
  ]
}, null, 2);

export const enrichCandidate = async ({ item, scoring, patternIds }) => {
  const llmText = await callLlm({
    system: SYSTEM_PROMPT,
    prompt: buildPrompt({ item, scoring, patternIds }),
    maxTokens: 700,
    temperature: 0.1
  }).catch(() => null);

  const parsed = parseJson(llmText);
  if (!parsed) {
    return fallbackEnrichment({ item, scoring, patternIds });
  }

  const noveltyScore = clampNovelty(parsed.novelty_score);
  const campaignName = parsed.campaign_name || item.normalizedName || item.title;
  const brand = parsed.brand || item.publisher || null;
  const matchedPatternIds = Array.isArray(parsed.matched_pattern_ids)
    ? parsed.matched_pattern_ids.filter((value) => typeof value === 'string')
    : patternIds;

  return {
    should_queue: Boolean(parsed.should_queue) && noveltyScore >= 3,
    is_audio_advertising: Boolean(parsed.is_audio_advertising),
    novelty_score: noveltyScore,
    campaign_name: campaignName,
    campaign_key: parsed.campaign_key || buildCampaignKey(brand, campaignName),
    brand,
    agency: parsed.agency || null,
    audio_mechanic: parsed.audio_mechanic || inferAudioMechanic(matchedPatternIds),
    summary: parsed.summary || item.description || item.title,
    novelty_reason: parsed.novelty_reason || 'LLM enrichment returned no explanation.',
    matched_pattern_ids: matchedPatternIds,
    confidence: ['high', 'medium', 'low'].includes(parsed.confidence) ? parsed.confidence : 'medium',
    enrichment_method: llmText ? 'llm' : 'heuristic'
  };
};

export { buildCampaignKey };
