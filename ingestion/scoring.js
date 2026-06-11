import {
  AUDIO_KEYWORDS,
  BUZZ_KEYWORDS,
  CAMPAIGN_CONTEXT_KEYWORDS,
  INNOVATION_KEYWORDS,
  PATTERN_KEYWORDS
} from './config.js';

const scoreTextHits = (text, terms, pointsPerHit, maxScore) => {
  const lc = text.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (lc.includes(term)) hits += 1;
  }
  return Math.min(maxScore, hits * pointsPerHit);
};

export const inferPatternIds = (text) => {
  const lc = text.toLowerCase();
  const ids = [];
  for (const [patternId, keywords] of Object.entries(PATTERN_KEYWORDS)) {
    if (keywords.some((term) => lc.includes(term))) {
      ids.push(patternId);
    }
  }
  return ids;
};

export const isAudioRelevant = (title, description = '') => {
  const text = `${title} ${description}`.toLowerCase();
  return AUDIO_KEYWORDS.some((term) => text.includes(term));
};

export const likelyCampaignTitle = (title) => title
  .replace(/\|[^|]+$/g, '')
  .replace(/\s+-\s+[^-]+$/g, '')
  .trim();

export const blendDiscoveryAndNoveltyScore = ({ discoveryScore, noveltyScore }) => Math.min(
  50,
  Math.round((discoveryScore * 0.55) + ((noveltyScore || 0) * 5))
);

export const scoreCandidate = ({ title, description, sourceType, url }) => {
  const fullText = `${title} ${description || ''}`;
  const audio = scoreTextHits(fullText, AUDIO_KEYWORDS, 2, 20);
  const novelty = scoreTextHits(fullText, INNOVATION_KEYWORDS, 2, 12);
  const buzz = scoreTextHits(fullText, BUZZ_KEYWORDS, 2, 12);
  const campaignContext = scoreTextHits(fullText, CAMPAIGN_CONTEXT_KEYWORDS, 2, 8);

  let sourceTrust = 4;
  if (sourceType === 'primary') sourceTrust = 7;
  if (sourceType === 'secondary') sourceTrust = 5;
  if (sourceType === 'tertiary') sourceTrust = 2;

  const patternIds = inferPatternIds(fullText);
  const patternFit = Math.min(10, patternIds.length * 3);
  const linkBonus = url && /^https?:\/\//i.test(url) ? 2 : 0;

  const total = Math.min(
    50,
    audio + novelty + buzz + campaignContext + sourceTrust + patternFit + linkBonus
  );

  return {
    total,
    components: {
      audio,
      novelty,
      buzz,
      campaign_context: campaignContext,
      source_trust: sourceTrust,
      pattern_fit: patternFit,
      link_bonus: linkBonus
    },
    patternIds
  };
};
