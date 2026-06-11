import express from 'express';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { DEFAULT_AUTO_APPROVE_THRESHOLD, DEFAULT_DISCOVERY_THRESHOLD } from './ingestion/config.js';
import { ensureIngestionTables } from './ingestion/db.js';
import { enrichCandidate } from './ingestion/enrichment.js';
import { deriveCampaignKey } from './ingestion/dedupe.js';
import { blendDiscoveryAndNoveltyScore } from './ingestion/scoring.js';
import { runScrape } from './scripts/scraper.js';

const app = express();
const PORT = process.env.PORT || 3000;
const mediaAutofillEnabled = (process.env.AUTO_MEDIA_FILL_ENABLED || 'true').toLowerCase() !== 'false';
const mediaAutofillOverwrite = (process.env.AUTO_MEDIA_FILL_OVERWRITE || 'false').toLowerCase() === 'true';
const mediaAutofillIntervalHours = Number(process.env.AUTO_MEDIA_FILL_INTERVAL_HOURS || '24');
const dbPath = process.env.DB_PATH || path.join(process.cwd(), 'db', 'audio.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
let mediaAutofillInProgress = false;
let analystDataDirty = true;

// Lightweight migration runner for runtime-only tables used by scraping workflow.
ensureIngestionTables(db);
db.exec(`
  CREATE TABLE IF NOT EXISTS entity_profiles (
    entity_type TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    slug TEXT NOT NULL,
    display_name TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    strongest_patterns_json TEXT NOT NULL,
    standout_campaign_ids_json TEXT NOT NULL,
    evidence_snippets_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_key)
  );
  CREATE TABLE IF NOT EXISTS entity_campaign_rollups (
    entity_type TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    campaign_name TEXT NOT NULL,
    campaign_year INTEGER NOT NULL,
    verification_status TEXT NOT NULL,
    campaign_score REAL NOT NULL,
    source_confidence REAL NOT NULL,
    recency_score REAL NOT NULL,
    pattern_ids_json TEXT NOT NULL,
    award_count INTEGER NOT NULL,
    contribution_score REAL NOT NULL,
    summary_excerpt TEXT,
    PRIMARY KEY (entity_type, entity_key, campaign_id)
  );
  CREATE TABLE IF NOT EXISTS entity_aliases (
    entity_type TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    alias TEXT NOT NULL,
    PRIMARY KEY (entity_type, alias)
  );
  CREATE TABLE IF NOT EXISTS scrape_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_type TEXT NOT NULL,
    threshold INTEGER NOT NULL,
    auto_approve_threshold INTEGER,
    status TEXT NOT NULL,
    inserted_candidates INTEGER NOT NULL DEFAULT 0,
    auto_approved_count INTEGER NOT NULL DEFAULT 0,
    scanned_sources INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    summary_json TEXT,
    error_message TEXT
  );
`);

const hasCampaignColumn = (columnName) => {
  const columns = db.prepare(`PRAGMA table_info(campaigns)`).all();
  return columns.some((column) => column.name === columnName);
};

if (!hasCampaignColumn('thumbnail_url')) {
  db.exec(`ALTER TABLE campaigns ADD COLUMN thumbnail_url TEXT`);
}
if (!hasCampaignColumn('brand_logo_url')) {
  db.exec(`ALTER TABLE campaigns ADD COLUMN brand_logo_url TEXT`);
}
if (!hasCampaignColumn('case_film_url')) {
  db.exec(`ALTER TABLE campaigns ADD COLUMN case_film_url TEXT`);
}
if (!hasCampaignColumn('deep_dive_url')) {
  db.exec(`ALTER TABLE campaigns ADD COLUMN deep_dive_url TEXT`);
}
if (!hasCampaignColumn('deep_dive_label')) {
  db.exec(`ALTER TABLE campaigns ADD COLUMN deep_dive_label TEXT`);
}

const requireAuth = (req, res, next) => {
  const password = process.env.APP_PASSWORD;
  if (!password) return next();

  const header = req.headers.authorization || '';
  const [scheme, encoded] = header.split(' ');
  if (scheme !== 'Basic' || !encoded) {
    res.set('WWW-Authenticate', 'Basic realm="Audio Innovation"');
    return res.status(401).send('Authentication required.');
  }
  const decoded = Buffer.from(encoded, 'base64').toString('utf-8');
  const [, pass] = decoded.split(':');
  if (pass !== password) {
    res.set('WWW-Authenticate', 'Basic realm="Audio Innovation"');
    return res.status(401).send('Invalid credentials.');
  }
  return next();
};

app.post('/webhooks/n8n/audio-weekly', (req, res) => {
  const token = req.get('x-agent-token');
  const expected = process.env.AUDIO_INNOVATION_AGENT_TOKEN || 'studio-resonate-temp-2026';

  if (!token || token !== expected) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }

  const payload = req.body || {};
  console.log('n8n webhook received', {
    weekOf: payload.weekOf,
    campaignCount: payload.campaignCount
  });

  return res.status(200).json({ ok: true });
});

app.use(requireAuth);
app.use(express.json());
app.use(express.static(path.join(process.cwd(), 'public')));

app.get('/api/patterns', (req, res) => {
  const patterns = db.prepare(`
    SELECT id, name, definition, ingredients, examples, risks
    FROM patterns
    ORDER BY name ASC
  `).all().map((row) => ({
    ...row,
    ingredients: JSON.parse(row.ingredients),
    examples: JSON.parse(row.examples),
    risks: JSON.parse(row.risks)
  }));
  res.json(patterns);
});

const slugify = (value) => value
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/(^-|-$)+/g, '')
  .slice(0, 80);

const fetchText = async (url, timeoutMs = 10000) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AudioInnovationAgent/1.0 (+media metadata crawler)'
      }
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, 300000);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const resolveUrl = (baseUrl, candidate) => {
  if (!candidate) return null;
  try {
    return new URL(candidate, baseUrl).toString();
  } catch {
    return null;
  }
};

const extractMetaContent = (html, attrName, attrValue) => {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>`,
    'i'
  );
  const match = html.match(re);
  return match ? match[1].trim() : null;
};

const extractLinkHref = (html, relNeedle) => {
  const relEscaped = relNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `<link[^>]*rel=["'][^"']*${relEscaped}[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>`,
    'i'
  );
  const match = html.match(re);
  return match ? match[1].trim() : null;
};

const toEmbedUrl = (url) => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/embed/')) {
        return parsed.toString();
      }
      const id = parsed.searchParams.get('v');
      return id ? `https://www.youtube.com/embed/${id}` : null;
    }
    if (host.includes('youtu.be')) {
      const id = parsed.pathname.replace('/', '').trim();
      return id ? `https://www.youtube.com/embed/${id}` : null;
    }
    if (host.includes('vimeo.com')) {
      const id = parsed.pathname.split('/').filter(Boolean).pop();
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch {
    return null;
  }
  return null;
};

const extractMediaCandidatesFromHtml = (html, pageUrl) => {
  const ogImage = extractMetaContent(html, 'property', 'og:image')
    || extractMetaContent(html, 'name', 'twitter:image')
    || extractMetaContent(html, 'property', 'og:image:url');
  const ogVideo = extractMetaContent(html, 'property', 'og:video:url')
    || extractMetaContent(html, 'property', 'og:video')
    || extractMetaContent(html, 'name', 'twitter:player');
  const ogLogo = extractMetaContent(html, 'property', 'og:logo');
  const appleIcon = extractLinkHref(html, 'apple-touch-icon');
  const icon = extractLinkHref(html, 'icon');

  return {
    thumbnail_url: resolveUrl(pageUrl, ogImage),
    case_film_url: resolveUrl(pageUrl, ogVideo),
    brand_logo_url: resolveUrl(pageUrl, ogLogo || appleIcon || icon)
  };
};

const mergeMediaFields = (current, incoming, overwrite = false) => {
  const next = {
    thumbnail_url: current.thumbnail_url || null,
    brand_logo_url: current.brand_logo_url || null,
    case_film_url: current.case_film_url || null
  };
  if (overwrite || !next.thumbnail_url) {
    if (incoming.thumbnail_url) next.thumbnail_url = incoming.thumbnail_url;
  }
  if (overwrite || !next.brand_logo_url) {
    if (incoming.brand_logo_url) next.brand_logo_url = incoming.brand_logo_url;
  }
  if (overwrite || !next.case_film_url) {
    if (incoming.case_film_url) next.case_film_url = incoming.case_film_url;
  }
  return next;
};

const pickPreferredDeepDiveSource = (sources, brand, agency) => {
  const b = (brand || '').toLowerCase();
  const a = (agency || '').toLowerCase();
  const scored = sources
    .filter((source) => source.url)
    .map((source) => {
      let score = 0;
      if (source.type === 'primary') score += 50;
      else if (source.type === 'secondary') score += 30;
      else if (source.type === 'tertiary') score += 10;
      const publisher = (source.publisher || '').toLowerCase();
      if (b && publisher.includes(b)) score += 20;
      if (a && publisher.includes(a)) score += 20;
      return { source, score };
    })
    .sort((left, right) => right.score - left.score);

  if (!scored.length) return null;
  return scored[0].source;
};

const autofillCampaignMedia = async (campaignId, overwrite = false) => {
  const campaign = db.prepare(`
    SELECT id, thumbnail_url, brand_logo_url, case_film_url
    FROM campaigns
    WHERE id = ?
  `).get(campaignId);

  if (!campaign) {
    return { ok: false, error: 'Campaign not found', status: 404 };
  }

  const sourceRows = db.prepare(`
    SELECT s.url
    FROM campaign_sources cs
    JOIN sources s ON s.id = cs.source_id
    WHERE cs.campaign_id = ? AND s.url IS NOT NULL
    ORDER BY s.type, s.publisher, s.title
  `).all(campaignId);

  const uniqueUrls = [...new Set(sourceRows.map((row) => row.url).filter(Boolean))];
  if (!uniqueUrls.length) {
    return { ok: false, error: 'No source URLs found for this campaign', status: 400 };
  }

  let merged = {
    thumbnail_url: campaign.thumbnail_url || null,
    brand_logo_url: campaign.brand_logo_url || null,
    case_film_url: campaign.case_film_url || null
  };
  let scanned = 0;

  for (const url of uniqueUrls) {
    scanned += 1;
    let incoming = {
      thumbnail_url: null,
      brand_logo_url: null,
      case_film_url: toEmbedUrl(url)
    };

    const html = await fetchText(url);
    if (html) {
      const extracted = extractMediaCandidatesFromHtml(html, url);
      incoming = {
        thumbnail_url: extracted.thumbnail_url,
        brand_logo_url: extracted.brand_logo_url,
        case_film_url: extracted.case_film_url || incoming.case_film_url
      };
    }

    merged = mergeMediaFields(merged, incoming, overwrite);
    if (!overwrite && merged.thumbnail_url && merged.brand_logo_url && merged.case_film_url) {
      break;
    }
  }

  db.prepare(`
    UPDATE campaigns
    SET thumbnail_url = ?, brand_logo_url = ?, case_film_url = ?
    WHERE id = ?
  `).run(merged.thumbnail_url, merged.brand_logo_url, merged.case_film_url, campaignId);

  return {
    ok: true,
    scanned_sources: scanned,
    media: merged
  };
};

const autofillAllCampaignMedia = async (overwrite = false) => {
  const campaigns = db.prepare(`SELECT id FROM campaigns ORDER BY name`).all();
  let updated = 0;
  let failed = 0;
  let scannedSources = 0;
  const failures = [];

  for (const campaign of campaigns) {
    const result = await autofillCampaignMedia(campaign.id, overwrite);
    if (result.ok) {
      updated += 1;
      scannedSources += result.scanned_sources;
    } else {
      failed += 1;
      failures.push({ id: campaign.id, error: result.error });
    }
  }

  return {
    ok: true,
    total_campaigns: campaigns.length,
    updated_campaigns: updated,
    failed_campaigns: failed,
    scanned_sources: scannedSources,
    failures
  };
};

const runBackgroundMediaAutofill = async (reason = 'scheduled') => {
  if (!mediaAutofillEnabled || mediaAutofillInProgress) return;
  mediaAutofillInProgress = true;
  try {
    const result = await autofillAllCampaignMedia(mediaAutofillOverwrite);
    console.log(`[media-autofill] ${reason}`, result);
  } catch (err) {
    console.error(`[media-autofill] ${reason} failed`, err instanceof Error ? err.message : err);
  } finally {
    mediaAutofillInProgress = false;
  }
};

const getCampaignsWithRelations = (where = '', params = {}) => {
  const rows = db.prepare(`
    SELECT c.*
    FROM campaigns c
    ${where}
    ORDER BY c.year DESC, c.name ASC
  `).all(params).map((row) => ({
    ...row,
    scores: JSON.parse(row.scores),
    awards: JSON.parse(row.awards)
  }));

  const campaignIds = rows.map(r => r.id);
  const patternsByCampaign = new Map();
  const sourcesByCampaign = new Map();

  if (campaignIds.length) {
    const placeholders = campaignIds.map(() => '?').join(',');

    const patternRows = db.prepare(`
      SELECT cp.campaign_id, p.id, p.name
      FROM campaign_patterns cp
      JOIN patterns p ON p.id = cp.pattern_id
      WHERE cp.campaign_id IN (${placeholders})
      ORDER BY p.name
    `).all(...campaignIds);

    for (const row of patternRows) {
      if (!patternsByCampaign.has(row.campaign_id)) {
        patternsByCampaign.set(row.campaign_id, []);
      }
      patternsByCampaign.get(row.campaign_id).push({ id: row.id, name: row.name });
    }

    const sourceRows = db.prepare(`
      SELECT cs.campaign_id, s.id, s.title, s.publisher, s.url, s.type
      FROM campaign_sources cs
      JOIN sources s ON s.id = cs.source_id
      WHERE cs.campaign_id IN (${placeholders})
      ORDER BY s.type, s.publisher, s.title
    `).all(...campaignIds);

    for (const row of sourceRows) {
      if (!sourcesByCampaign.has(row.campaign_id)) {
        sourcesByCampaign.set(row.campaign_id, []);
      }
      sourcesByCampaign.get(row.campaign_id).push({
        id: row.id,
        title: row.title,
        publisher: row.publisher,
        url: row.url,
        type: row.type
      });
    }
  }

  return rows.map((row) => {
    const sources = sourcesByCampaign.get(row.id) || [];
    const preferred = pickPreferredDeepDiveSource(sources, row.brand, row.agency);
    return {
      ...row,
      deep_dive_url: row.deep_dive_url || preferred?.url || null,
      deep_dive_label: row.deep_dive_label || (preferred ? `${preferred.publisher}: ${preferred.title}` : null),
      patterns: patternsByCampaign.get(row.id) || [],
      sources
    };
  });
};

const ANALYST_SOURCE_CONFIDENCE = {
  primary: 1,
  internal: 0.9,
  secondary: 0.72,
  tertiary: 0.5
};

const ANALYST_QUESTION_TYPES = {
  'innovative-agencies': {
    label: 'Most innovative agencies in audio today',
    entity: 'agency',
    mode: 'innovation'
  },
  'novel-brands': {
    label: 'Most novel brands in audio',
    entity: 'brand',
    mode: 'novelty'
  },
  'participatory-leaders': {
    label: 'Who is strongest in participatory audio',
    entity: 'agency',
    mode: 'innovation',
    patternIds: ['participatory-hotline', 'voice-notes-whatsapp', 'ugc-audio']
  },
  'accessibility-leaders': {
    label: 'Who is strongest in accessibility-led audio',
    entity: 'agency',
    mode: 'innovation',
    patternIds: ['empathy-accessibility']
  },
  'consistent-vs-experimental': {
    label: 'Who is most consistent versus most experimental',
    entity: 'agency',
    mode: 'dual'
  }
};

const mean = (values) => values.length
  ? values.reduce((sum, value) => sum + value, 0) / values.length
  : 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const normalizeEntityKey = (value = '') => value
  .trim()
  .toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim() || 'unknown';

const getCurrentYear = () => new Date().getUTCFullYear();

const getWindowStartYear = (windowName) => {
  const currentYear = getCurrentYear();
  if (windowName === '3y') return currentYear - 2;
  if (windowName === '5y') return currentYear - 4;
  return null;
};

const getRecencyScore = (year) => {
  const delta = Math.max(0, getCurrentYear() - Number(year || getCurrentYear()));
  return clamp(Math.exp(-0.35 * delta), 0.18, 1);
};

const getSourceConfidenceForCampaign = (campaign) => {
  const sources = Array.isArray(campaign.sources) ? campaign.sources : [];
  if (!sources.length) return 0.55;
  return mean(sources.map((source) => ANALYST_SOURCE_CONFIDENCE[source.type] || 0.6));
};

const getPatternDensityScore = (campaign) => {
  const patternCount = Array.isArray(campaign.patterns) ? campaign.patterns.length : 0;
  return clamp(patternCount / 3, 0, 1);
};

const getAwardSignalForCampaign = (campaign) => {
  const awardCount = Array.isArray(campaign.awards) ? campaign.awards.filter(Boolean).length : 0;
  return clamp(awardCount / 3, 0, 1);
};

const getCampaignAnalystMetrics = (campaign) => {
  const scores = campaign.scores || {};
  const novelty = Number(scores.novelty || 0);
  const audioCentrality = Number(scores.audio_centrality || 0);
  const execution = Number(scores.execution || 0);
  const culturalImpact = Number(scores.cultural_impact || 0);
  const transferability = Number(scores.transferability || 0);
  const recencyScore = getRecencyScore(campaign.year);
  const patternDensity = getPatternDensityScore(campaign);
  const awardSignal = getAwardSignalForCampaign(campaign);
  const sourceConfidence = getSourceConfidenceForCampaign(campaign);
  const innovation10 = (
    novelty * 0.35 +
    audioCentrality * 0.20 +
    execution * 0.15 +
    culturalImpact * 0.10 +
    (recencyScore * 10) * 0.10 +
    (patternDensity * 10) * 0.05 +
    (((awardSignal * 0.6) + (sourceConfidence * 0.4)) * 10) * 0.05
  );

  return {
    novelty,
    audio_centrality: audioCentrality,
    execution,
    cultural_impact: culturalImpact,
    transferability,
    recency_score: recencyScore,
    pattern_density_score: patternDensity,
    award_signal: awardSignal,
    source_confidence: sourceConfidence,
    innovation_score_10: innovation10,
    innovation_score_100: innovation10 * 10,
    pattern_ids: (campaign.patterns || []).map((pattern) => pattern.id),
    pattern_names: (campaign.patterns || []).map((pattern) => pattern.name),
    award_count: Array.isArray(campaign.awards) ? campaign.awards.filter(Boolean).length : 0
  };
};

const describeConfidence = (sourceConfidence, verifiedCampaignCount) => {
  if (sourceConfidence >= 0.82 && verifiedCampaignCount >= 2) return 'high';
  if (sourceConfidence >= 0.65 && verifiedCampaignCount >= 1) return 'medium';
  return 'emerging';
};

const getEntityEvidenceFactor = (campaignCount) => {
  if (campaignCount >= 4) return 1;
  if (campaignCount === 3) return 0.96;
  if (campaignCount === 2) return 0.92;
  return 0.85;
};

const getVariance = (values) => {
  if (!values.length) return 0;
  const avg = mean(values);
  return mean(values.map((value) => (value - avg) ** 2));
};

const buildEntityExplanation = (entity, mode) => {
  const strengths = [];
  if (entity.metrics.avg_novelty >= 8) strengths.push('very strong novelty');
  if (entity.metrics.avg_audio_centrality >= 8) strengths.push('audio-first execution');
  if (entity.metrics.avg_execution >= 8) strengths.push('strong craft');
  if (entity.metrics.avg_cultural_impact >= 7.5) strengths.push('meaningful cultural impact');
  if (entity.metrics.recency_score >= 0.7) strengths.push('recent activity');
  if (entity.metrics.pattern_diversity_score >= 0.55) strengths.push('pattern diversity');
  if (entity.metrics.source_confidence >= 0.78) strengths.push('high-confidence sourcing');

  const leadStrength = strengths.slice(0, 3).join(', ') || 'balanced campaign performance';
  if (mode === 'novelty') {
    return `${entity.display_name} ranks highly because its work shows standout novelty, fresh mechanics, and enough recent evidence to trust the pattern.`;
  }
  if (mode === 'consistency') {
    return `${entity.display_name} ranks as consistent because it delivers repeatable quality across multiple campaigns without leaning on a single breakout case.`;
  }
  if (mode === 'experimental') {
    return `${entity.display_name} ranks as experimental because it combines high novelty with varied audio patterns and less formulaic execution.`;
  }
  return `${entity.display_name} ranks highly because its campaigns show ${leadStrength}, supported by cited campaign evidence.`;
};

const summarizeCriteria = ({ mode, verification, window, patternIds }) => {
  const parts = [];
  if (mode === 'innovation') {
    parts.push('weighted innovation: novelty 35%, audio centrality 20%, execution 15%, cultural impact 10%, recency 10%, pattern diversity 5%, awards/source confidence 5%');
  } else if (mode === 'novelty') {
    parts.push('novelty-forward ranking with recency and pattern diversity');
  } else if (mode === 'consistency') {
    parts.push('innovation weighted with low score variance across campaigns');
  } else if (mode === 'experimental') {
    parts.push('novelty, pattern diversity, variance, and recency');
  }
  parts.push(verification === 'all' ? 'verified and unverified campaigns included' : 'verified campaigns only');
  parts.push(window === 'all' ? 'all years' : `${window} window`);
  if (patternIds?.length) parts.push(`pattern focus: ${patternIds.join(', ')}`);
  return parts;
};

const createEntityAggregate = (entityType, displayName, key, campaigns, mode = 'innovation') => {
  const campaignMetrics = campaigns.map((campaign) => ({
    campaign,
    metrics: getCampaignAnalystMetrics(campaign)
  }));

  const avgNovelty = mean(campaignMetrics.map((item) => item.metrics.novelty));
  const avgAudio = mean(campaignMetrics.map((item) => item.metrics.audio_centrality));
  const avgExecution = mean(campaignMetrics.map((item) => item.metrics.execution));
  const avgImpact = mean(campaignMetrics.map((item) => item.metrics.cultural_impact));
  const avgTransferability = mean(campaignMetrics.map((item) => item.metrics.transferability));
  const recencyScore = mean(campaignMetrics.map((item) => item.metrics.recency_score));
  const sourceConfidence = mean(campaignMetrics.map((item) => item.metrics.source_confidence));
  const awardSignal = clamp(mean(campaignMetrics.map((item) => item.metrics.award_count)) / 2, 0, 1);
  const uniquePatternIds = [...new Set(campaignMetrics.flatMap((item) => item.metrics.pattern_ids))];
  const patternDiversityScore = clamp(uniquePatternIds.length / Math.max(3, campaigns.length * 1.75), 0, 1);
  const evidenceFactor = getEntityEvidenceFactor(campaigns.length);
  const innovationBase = (
    avgNovelty * 0.35 +
    avgAudio * 0.20 +
    avgExecution * 0.15 +
    avgImpact * 0.10 +
    (recencyScore * 10) * 0.10 +
    (patternDiversityScore * 10) * 0.05 +
    (((awardSignal * 0.6) + (sourceConfidence * 0.4)) * 10) * 0.05
  ) * evidenceFactor;

  const campaignScoreValues = campaignMetrics.map((item) => item.metrics.innovation_score_10);
  const scoreVariance = getVariance(campaignScoreValues);
  const consistencyBase = clamp((1 - (Math.sqrt(scoreVariance) / 3.5)) * Math.min(1, 0.65 + campaigns.length * 0.12), 0, 1);
  const campaignBreadthScore = clamp((campaigns.length - 1) / 3, 0, 1);
  const noveltyScore = (
    ((avgNovelty / 10) * 0.7) +
    (recencyScore * 0.15) +
    (patternDiversityScore * 0.15)
  ) * 100 * evidenceFactor;
  const consistencyScore = (
    ((innovationBase / 10) * 0.35) +
    (consistencyBase * 0.15) +
    (campaignBreadthScore * 0.5)
  ) * 100;
  const experimentalScore = (
    ((avgNovelty / 10) * 0.4) +
    (patternDiversityScore * 0.25) +
    (clamp(Math.sqrt(scoreVariance) / 2.5, 0, 1) * 0.2) +
    (recencyScore * 0.15)
  ) * 100 * evidenceFactor;

  const verifiedCampaignCount = campaigns.filter((campaign) => campaign.verification_status === 'verified').length;
  const strongestPatternMap = new Map();
  for (const { campaign } of campaignMetrics) {
    for (const pattern of campaign.patterns || []) {
      const current = strongestPatternMap.get(pattern.id) || { id: pattern.id, name: pattern.name, count: 0 };
      current.count += 1;
      strongestPatternMap.set(pattern.id, current);
    }
  }

  const strongestPatterns = [...strongestPatternMap.values()]
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    .slice(0, 4);

  const standoutCampaigns = [...campaignMetrics]
    .sort((left, right) => right.metrics.innovation_score_10 - left.metrics.innovation_score_10)
    .slice(0, 3)
    .map((item) => ({
      id: item.campaign.id,
      name: item.campaign.name,
      brand: item.campaign.brand,
      agency: item.campaign.agency,
      year: item.campaign.year,
      verification_status: item.campaign.verification_status,
      summary: item.campaign.summary,
      campaign_score: Math.round(item.metrics.innovation_score_100 * 10) / 10,
      source_confidence: Math.round(item.metrics.source_confidence * 100),
      pattern_names: item.metrics.pattern_names,
      scores: item.campaign.scores,
      awards: item.campaign.awards,
      sources: item.campaign.sources,
      thumbnail_url: item.campaign.thumbnail_url || null,
      brand_logo_url: item.campaign.brand_logo_url || null,
      case_film_url: item.campaign.case_film_url || null,
      deep_dive_url: item.campaign.deep_dive_url || null,
      deep_dive_label: item.campaign.deep_dive_label || null,
      patterns: item.campaign.patterns
    }));

  const campaignRollups = campaignMetrics.map((item) => ({
    campaign_id: item.campaign.id,
    campaign_name: item.campaign.name,
    campaign_year: Number(item.campaign.year),
    verification_status: item.campaign.verification_status,
    campaign_score: Math.round(item.metrics.innovation_score_100 * 10) / 10,
    source_confidence: item.metrics.source_confidence,
    recency_score: item.metrics.recency_score,
    pattern_ids: item.metrics.pattern_ids,
    award_count: item.metrics.award_count,
    contribution_score: Math.round((item.metrics.innovation_score_100 * evidenceFactor) * 10) / 10,
    summary_excerpt: (item.campaign.summary || '').slice(0, 280)
  }));

  const metrics = {
    campaign_count: campaigns.length,
    verified_campaign_count: verifiedCampaignCount,
    avg_novelty: Math.round(avgNovelty * 10) / 10,
    avg_audio_centrality: Math.round(avgAudio * 10) / 10,
    avg_execution: Math.round(avgExecution * 10) / 10,
    avg_cultural_impact: Math.round(avgImpact * 10) / 10,
    avg_transferability: Math.round(avgTransferability * 10) / 10,
    weighted_innovation_score: Math.round(innovationBase * 10) / 10,
    recency_score: Math.round(recencyScore * 100) / 100,
    pattern_diversity_score: Math.round(patternDiversityScore * 100) / 100,
    award_signal_score: Math.round(awardSignal * 100) / 100,
    source_confidence: Math.round(sourceConfidence * 100) / 100,
    consistency_score: Math.round(clamp(consistencyScore, 0, 100) * 10) / 10,
    experimental_score: Math.round(clamp(experimentalScore, 0, 100) * 10) / 10,
    novelty_score: Math.round(clamp(noveltyScore, 0, 100) * 10) / 10,
    last_seen_year: Math.max(...campaigns.map((campaign) => Number(campaign.year || 0)), 0),
    confidence_label: describeConfidence(sourceConfidence, verifiedCampaignCount)
  };

  const scoreByMode = {
    innovation: metrics.weighted_innovation_score * 10,
    novelty: metrics.novelty_score,
    consistency: metrics.consistency_score,
    experimental: metrics.experimental_score
  };

  const evidenceSnippets = standoutCampaigns.map((campaign) => (
    `${campaign.name} (${campaign.year}) scored ${campaign.campaign_score.toFixed(1)} and reinforces ${displayName}'s strength in ${campaign.pattern_names.slice(0, 2).join(' and ') || 'audio innovation'}.`
  ));

  const entity = {
    entity_type: entityType,
    entity_key: key,
    slug: slugify(`${entityType}-${displayName}`),
    display_name: displayName,
    metrics,
    strongest_patterns: strongestPatterns,
    standout_campaigns: standoutCampaigns,
    campaign_rollups: campaignRollups,
    evidence_snippets: evidenceSnippets,
    score_by_mode: scoreByMode
  };

  entity.explanation = buildEntityExplanation(entity, mode);
  entity.primary_score = Math.round((scoreByMode[mode] || scoreByMode.innovation) * 10) / 10;
  return entity;
};

const buildAnalystProfiles = ({
  entity = 'agency',
  verification = 'verified',
  window = 'all',
  patternIds = [],
  mode = 'innovation'
} = {}) => {
  const campaigns = getCampaignsWithRelations();
  const startYear = getWindowStartYear(window);
  const allowedPatternIds = new Set(patternIds.filter(Boolean));
  const groups = new Map();

  for (const campaign of campaigns) {
    if (verification !== 'all' && campaign.verification_status !== 'verified') continue;
    if (startYear && Number(campaign.year) < startYear) continue;
    if (allowedPatternIds.size) {
      const campaignPatternIds = new Set((campaign.patterns || []).map((pattern) => pattern.id));
      const matchesPattern = [...allowedPatternIds].some((patternId) => campaignPatternIds.has(patternId));
      if (!matchesPattern) continue;
    }

    const displayName = entity === 'brand' ? campaign.brand : campaign.agency;
    const key = normalizeEntityKey(displayName);
    if (!groups.has(key)) {
      groups.set(key, {
        display_name: displayName,
        campaigns: []
      });
    }
    groups.get(key).campaigns.push(campaign);
  }

  return [...groups.entries()]
    .map(([key, entry]) => createEntityAggregate(entity, entry.display_name, key, entry.campaigns, mode))
    .sort((left, right) => right.primary_score - left.primary_score || right.metrics.verified_campaign_count - left.metrics.verified_campaign_count || left.display_name.localeCompare(right.display_name));
};

const rebuildAnalystData = () => {
  const insertProfile = db.prepare(`
    INSERT INTO entity_profiles (
      entity_type, entity_key, slug, display_name, metrics_json,
      strongest_patterns_json, standout_campaign_ids_json, evidence_snippets_json, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRollup = db.prepare(`
    INSERT INTO entity_campaign_rollups (
      entity_type, entity_key, campaign_id, campaign_name, campaign_year,
      verification_status, campaign_score, source_confidence, recency_score,
      pattern_ids_json, award_count, contribution_score, summary_excerpt
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const profiles = [
    ...buildAnalystProfiles({ entity: 'agency', verification: 'all', window: 'all', mode: 'innovation' }),
    ...buildAnalystProfiles({ entity: 'brand', verification: 'all', window: 'all', mode: 'innovation' })
  ];

  const transaction = db.transaction(() => {
    db.prepare('DELETE FROM entity_profiles').run();
    db.prepare('DELETE FROM entity_campaign_rollups').run();
    const now = new Date().toISOString();

    for (const profile of profiles) {
      insertProfile.run(
        profile.entity_type,
        profile.entity_key,
        profile.slug,
        profile.display_name,
        JSON.stringify(profile.metrics),
        JSON.stringify(profile.strongest_patterns),
        JSON.stringify(profile.standout_campaigns.map((campaign) => campaign.id)),
        JSON.stringify(profile.evidence_snippets),
        now
      );

      for (const campaign of profile.campaign_rollups) {
        insertRollup.run(
          profile.entity_type,
          profile.entity_key,
          campaign.campaign_id,
          campaign.campaign_name,
          campaign.campaign_year,
          campaign.verification_status,
          campaign.campaign_score,
          campaign.source_confidence,
          campaign.recency_score,
          JSON.stringify(campaign.pattern_ids),
          campaign.award_count,
          campaign.contribution_score,
          campaign.summary_excerpt
        );
      }
    }
  });

  transaction();
  analystDataDirty = false;
  return profiles;
};

const ensureAnalystData = () => {
  if (!analystDataDirty) {
    const count = db.prepare('SELECT COUNT(*) AS count FROM entity_profiles').get().count;
    if (count > 0) return;
  }
  rebuildAnalystData();
};

const markAnalystDataDirty = () => {
  analystDataDirty = true;
};

const createScrapeRun = ({ triggerType, threshold, autoApproveThreshold }) => {
  const startedAt = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO scrape_runs (
      trigger_type, threshold, auto_approve_threshold, status, started_at
    ) VALUES (?, ?, ?, 'running', ?)
  `).run(triggerType, threshold, autoApproveThreshold ?? null, startedAt);
  return {
    id: result.lastInsertRowid,
    started_at: startedAt
  };
};

const finalizeScrapeRun = ({
  id,
  status,
  insertedCandidates = 0,
  autoApprovedCount = 0,
  scannedSources = 0,
  summary = {},
  errorMessage = null
}) => {
  db.prepare(`
    UPDATE scrape_runs
    SET status = ?,
        inserted_candidates = ?,
        auto_approved_count = ?,
        scanned_sources = ?,
        completed_at = ?,
        summary_json = ?,
        error_message = ?
    WHERE id = ?
  `).run(
    status,
    insertedCandidates,
    autoApprovedCount,
    scannedSources,
    new Date().toISOString(),
    JSON.stringify(summary || {}),
    errorMessage,
    id
  );
};

const autoApproveCandidates = ({ minScore = DEFAULT_AUTO_APPROVE_THRESHOLD } = {}) => {
  const candidates = db.prepare(`
    SELECT *
    FROM scrape_candidates
    WHERE status = 'new' AND raw_score >= ?
    ORDER BY raw_score DESC, discovered_at DESC
  `).all(minScore);

  const approvedIds = [];
  for (const candidate of candidates) {
    const candidatePatternIds = JSON.parse(candidate.inferred_pattern_ids || '[]');
    const candidateScoreComponents = JSON.parse(candidate.score_components || '{}');
    const name = candidate.normalized_name || candidate.title;
    const id = slugify(name);
    const exists = db.prepare('SELECT id FROM campaigns WHERE id = ?').get(id);
    if (exists) continue;

    const scores = {
      novelty: Math.min(10, Math.max(1, Math.round(candidate.raw_score / 6))),
      audio_centrality: Math.min(10, Math.max(1, Math.round(((candidateScoreComponents.audio ?? 8)) / 2))),
      execution: 6,
      cultural_impact: Math.min(10, Math.max(1, Math.round(((candidateScoreComponents.buzz ?? 6)) / 2))),
      transferability: 6
    };

    db.prepare(`
      INSERT INTO campaigns (id, name, brand, agency, year, summary, scores, awards, verification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      name,
      'Unknown',
      'Unknown',
      getCurrentYear(),
      candidate.summary || candidate.title,
      JSON.stringify(scores),
      JSON.stringify([]),
      'unverified'
    );

    const insertPattern = db.prepare('INSERT OR IGNORE INTO campaign_patterns (campaign_id, pattern_id) VALUES (?, ?)');
    for (const patternId of candidatePatternIds) {
      insertPattern.run(id, patternId);
    }

    const sourceId = slugify(`${candidate.publisher}-${candidate.title}`);
    db.prepare(`
      INSERT OR IGNORE INTO sources (id, title, publisher, url, type)
      VALUES (?, ?, ?, ?, ?)
    `).run(sourceId, candidate.title, candidate.publisher, candidate.url, candidate.source_type || 'secondary');

    db.prepare(`
      INSERT OR IGNORE INTO campaign_sources (campaign_id, source_id)
      VALUES (?, ?)
    `).run(id, sourceId);

    db.prepare(`
      UPDATE scrape_candidates
      SET status = 'approved', reviewed_at = ?, review_notes = ?
      WHERE id = ?
    `).run(new Date().toISOString(), `Auto-approved at score >= ${minScore}`, candidate.id);

    approvedIds.push(id);
  }

  if (approvedIds.length) {
    markAnalystDataDirty();
  }

  return {
    approved_ids: approvedIds,
    count: approvedIds.length
  };
};

const reEnrichCandidates = async ({ threshold = DEFAULT_DISCOVERY_THRESHOLD, applyDisposition = true, limit = null } = {}) => {
  const rows = db.prepare(`
    SELECT *
    FROM scrape_candidates
    WHERE status = 'new'
    ORDER BY raw_score DESC, discovered_at DESC
  `).all();

  const candidates = Number.isFinite(limit) && limit > 0 ? rows.slice(0, limit) : rows;
  const update = db.prepare(`
    UPDATE scrape_candidates
    SET normalized_name = ?,
        summary = ?,
        raw_score = ?,
        score_components = ?,
        inferred_pattern_ids = ?,
        campaign_key = ?,
        inferred_brand = ?,
        inferred_agency = ?,
        audio_mechanic = ?,
        novelty_score = ?,
        novelty_reason = ?,
        enrichment_confidence = ?,
        enrichment_method = ?,
        enrichment_payload = ?,
        status = ?,
        reviewed_at = ?,
        review_notes = ?
    WHERE id = ?
  `);

  let refreshed = 0;
  let dismissed = 0;
  let retained = 0;

  for (const candidate of candidates) {
    const candidateScoreComponents = JSON.parse(candidate.score_components || '{}');
    const inferredPatternIds = JSON.parse(candidate.inferred_pattern_ids || '[]');
    const discoveryScore = Number(candidate.raw_score || 0);

    const enrichment = await enrichCandidate({
      item: {
        title: candidate.title,
        description: candidate.summary || candidate.title,
        normalizedName: candidate.normalized_name || candidate.title,
        publisher: candidate.publisher,
        sourceType: candidate.source_type || 'secondary',
        url: candidate.url
      },
      scoring: {
        total: discoveryScore,
        components: candidateScoreComponents,
        patternIds: inferredPatternIds
      },
      patternIds: inferredPatternIds
    });

    const blendedScore = blendDiscoveryAndNoveltyScore({
      discoveryScore,
      noveltyScore: enrichment.novelty_score
    });
    const nextStatus = applyDisposition && (!enrichment.is_audio_advertising || !enrichment.should_queue || blendedScore < threshold)
      ? 'dismissed'
      : 'new';
    const reviewNote = nextStatus === 'dismissed'
      ? `Re-enrichment filtered out: ${enrichment.novelty_reason || 'weak audio-innovation signal'}`
      : candidate.review_notes;

    update.run(
      enrichment.campaign_name || candidate.normalized_name || candidate.title,
      enrichment.summary || candidate.summary || candidate.title,
      blendedScore,
      JSON.stringify({
        ...candidateScoreComponents,
        novelty_score: enrichment.novelty_score,
        blended_score: blendedScore
      }),
      JSON.stringify((enrichment.matched_pattern_ids?.length ? enrichment.matched_pattern_ids : inferredPatternIds)),
      enrichment.campaign_key || candidate.campaign_key || deriveCampaignKey({
        brand: enrichment.brand || candidate.inferred_brand || candidate.publisher,
        name: enrichment.campaign_name || candidate.normalized_name || candidate.title
      }),
      enrichment.brand || candidate.inferred_brand || null,
      enrichment.agency || candidate.inferred_agency || null,
      enrichment.audio_mechanic || candidate.audio_mechanic || null,
      enrichment.novelty_score,
      enrichment.novelty_reason || null,
      enrichment.confidence || 'medium',
      enrichment.enrichment_method || 'heuristic',
      JSON.stringify(enrichment),
      nextStatus,
      nextStatus === 'dismissed' ? new Date().toISOString() : candidate.reviewed_at,
      reviewNote || null,
      candidate.id
    );

    refreshed += 1;
    if (nextStatus === 'dismissed') dismissed += 1;
    else retained += 1;
  }

  return {
    refreshed,
    dismissed,
    retained,
    threshold
  };
};

const runScheduledRefresh = async ({
  triggerType = 'manual',
  threshold = DEFAULT_DISCOVERY_THRESHOLD,
  autoApproveThreshold = null,
  overwriteMedia = false
} = {}) => {
  const run = createScrapeRun({
    triggerType,
    threshold,
    autoApproveThreshold
  });

  try {
    const scrapeResult = await runScrape({ db, threshold });
    let autoApprovalResult = { approved_ids: [], count: 0 };

    if (Number.isFinite(autoApproveThreshold) && autoApproveThreshold >= 0) {
      autoApprovalResult = autoApproveCandidates({ minScore: autoApproveThreshold });
    }

    if (overwriteMedia || autoApprovalResult.count > 0) {
      await autofillAllCampaignMedia(Boolean(overwriteMedia));
    }

    ensureAnalystData();
    const summary = {
      attempted_sources: scrapeResult.attempted_sources,
      fetched_sources: scrapeResult.fetched_sources,
      failed_sources: scrapeResult.failed_sources,
      audio_relevant_items: scrapeResult.audio_relevant_items,
      evaluated_items: scrapeResult.evaluated_items,
      skipped_non_novel: scrapeResult.skipped_non_novel,
      below_threshold: scrapeResult.below_threshold,
      inserted_candidates: scrapeResult.inserted_candidates,
      skipped_existing: scrapeResult.skipped_existing,
      auto_approved_count: autoApprovalResult.count,
      source_summaries: scrapeResult.source_summaries
    };

    finalizeScrapeRun({
      id: run.id,
      status: 'completed',
      insertedCandidates: scrapeResult.inserted_candidates,
      autoApprovedCount: autoApprovalResult.count,
      scannedSources: scrapeResult.fetched_sources,
      summary
    });

    return {
      ok: true,
      run_id: run.id,
      trigger_type: triggerType,
      threshold,
      auto_approve_threshold: autoApproveThreshold,
      scrape: scrapeResult,
      auto_approval: autoApprovalResult,
      summary
    };
  } catch (err) {
    finalizeScrapeRun({
      id: run.id,
      status: 'failed',
      errorMessage: err instanceof Error ? err.message : 'Unknown error'
    });
    throw err;
  }
};

const getSystemStatus = () => {
  ensureAnalystData();
  const counts = {
    campaigns: db.prepare('SELECT COUNT(*) AS count FROM campaigns').get().count,
    patterns: db.prepare('SELECT COUNT(*) AS count FROM patterns').get().count,
    verified_campaigns: db.prepare(`SELECT COUNT(*) AS count FROM campaigns WHERE verification_status = 'verified'`).get().count,
    pending_candidates: db.prepare(`SELECT COUNT(*) AS count FROM scrape_candidates WHERE status = 'new'`).get().count,
    approved_candidates: db.prepare(`SELECT COUNT(*) AS count FROM scrape_candidates WHERE status = 'approved'`).get().count
  };
  const lastRun = db.prepare(`
    SELECT id, trigger_type, threshold, auto_approve_threshold, status,
           inserted_candidates, auto_approved_count, scanned_sources,
           started_at, completed_at, summary_json, error_message
    FROM scrape_runs
    ORDER BY started_at DESC
    LIMIT 1
  `).get();

  return {
    counts,
    last_refresh: lastRun
      ? {
          ...lastRun,
          summary: lastRun.summary_json ? JSON.parse(lastRun.summary_json) : null
        }
      : null
  };
};

const getEntityDetail = ({ type, slug, verification = 'verified', window = 'all', patternIds = [] }) => {
  const profiles = buildAnalystProfiles({ entity: type, verification, window, patternIds, mode: 'innovation' });
  return profiles.find((profile) => profile.slug === slug) || null;
};

const buildDeterministicNarrative = (answerPayload) => {
  if (answerPayload.question_type === 'consistent-vs-experimental') {
    const consistent = answerPayload.primary_results?.[0];
    const experimental = answerPayload.secondary_results?.[0];
    if (!consistent || !experimental) {
      return 'The current filters do not produce enough evidence to compare consistency versus experimentation.';
    }
    return `${consistent.display_name} leads on consistency because it sustains strong scores across multiple campaigns, while ${experimental.display_name} stands out as the most experimental entity in the current result set.`;
  }

  const leader = answerPayload.primary_results?.[0];
  if (!leader) {
    return 'No entities match the current analyst filters yet.';
  }
  return `${leader.display_name} currently leads this view because its campaign set combines strong core scores with cited evidence and recent activity.`;
};

const stripTrailingSlash = (value = '') => value.replace(/\/+$/g, '');

const getLlmConfig = () => {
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

const buildNarrativePrompt = (answerPayload) => JSON.stringify({
  question_type: answerPayload.question_type,
  criteria: answerPayload.criteria,
  primary_results: answerPayload.primary_results?.slice(0, 3).map((entity) => ({
    display_name: entity.display_name,
    primary_score: entity.primary_score,
    explanation: entity.explanation,
    strongest_patterns: entity.strongest_patterns,
    standout_campaigns: entity.standout_campaigns?.slice(0, 2).map((campaign) => ({
      name: campaign.name,
      year: campaign.year,
      score: campaign.campaign_score
    }))
  })),
  secondary_results: answerPayload.secondary_results?.slice(0, 3).map((entity) => ({
    display_name: entity.display_name,
    primary_score: entity.primary_score,
    explanation: entity.explanation
  }))
});

const extractOpenAiStyleText = (payload) => {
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

const maybeGenerateClaudeNarrative = async (answerPayload) => {
  const llmConfig = getLlmConfig();
  if (!llmConfig) return buildDeterministicNarrative(answerPayload);

  const prompt = [
    'Write a concise analyst summary using only the provided structured evidence.',
    'Do not invent rankings, scores, entities, or citations.',
    'Keep it to 2-3 sentences.',
    buildNarrativePrompt(answerPayload)
  ].join('\n');

  try {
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
          temperature: 0.2,
          max_tokens: 220,
          messages: [
            {
              role: 'system',
              content: 'You are an internal analyst. Use only provided evidence and never invent rankings, scores, or citations.'
            },
            {
              role: 'user',
              content: prompt
            }
          ]
        })
      });
    } else {
      response = await fetch(`${llmConfig.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': llmConfig.apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: llmConfig.model,
          max_tokens: 220,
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
    }

    if (!response.ok) {
      return buildDeterministicNarrative(answerPayload);
    }
    const payload = await response.json();
    const text = llmConfig.apiStyle === 'openai'
      ? extractOpenAiStyleText(payload)
      : payload?.content?.find((item) => item.type === 'text')?.text?.trim();
    return text || buildDeterministicNarrative(answerPayload);
  } catch {
    return buildDeterministicNarrative(answerPayload);
  }
};

const buildVoiceScript = (answerPayload) => {
  const lead = answerPayload.primary_results?.[0];
  if (!lead) {
    return 'No analyst result is available for the current filters.';
  }
  return [
    `Audio innovation briefing.`,
    `${lead.display_name} is the current leader for ${answerPayload.interpreted_question.toLowerCase()}.`,
    lead.explanation,
    `Top supporting campaigns include ${lead.standout_campaigns.slice(0, 2).map((campaign) => `${campaign.name} from ${campaign.year}`).join(' and ')}.`
  ].join(' ');
};

app.get('/api/filters', (req, res) => {
  const brands = db.prepare('SELECT DISTINCT brand FROM campaigns ORDER BY brand').all().map(r => r.brand);
  const agencies = db.prepare('SELECT DISTINCT agency FROM campaigns ORDER BY agency').all().map(r => r.agency);
  const years = db.prepare('SELECT DISTINCT year FROM campaigns ORDER BY year DESC').all().map(r => r.year);
  const patterns = db.prepare('SELECT id, name FROM patterns ORDER BY name').all();
  res.json({ brands, agencies, years, patterns });
});

app.get('/api/status', (req, res) => {
  res.json(getSystemStatus());
});

app.get('/api/campaigns', (req, res) => {
  const { search, brand, agency, year, pattern, verification } = req.query;
  const clauses = [];
  const params = {};

  if (search) {
    clauses.push(`(c.name LIKE @search OR c.brand LIKE @search OR c.agency LIKE @search OR c.summary LIKE @search)`);
    params.search = `%${search}%`;
  }
  if (brand) {
    clauses.push('c.brand = @brand');
    params.brand = brand;
  }
  if (agency) {
    clauses.push('c.agency = @agency');
    params.agency = agency;
  }
  if (year) {
    clauses.push('c.year = @year');
    params.year = Number(year);
  }
  if (verification) {
    clauses.push('c.verification_status = @verification');
    params.verification = verification;
  }

  let join = '';
  if (pattern) {
    join = 'JOIN campaign_patterns cp ON cp.campaign_id = c.id';
    clauses.push('cp.pattern_id = @pattern');
    params.pattern = pattern;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const whereClause = `${join} ${where}`.trim();
  const result = getCampaignsWithRelations(whereClause ? whereClause : '', params);
  res.json(result);
});

app.get('/api/admin/campaigns', (req, res) => {
  res.json(getCampaignsWithRelations());
});

app.post('/api/admin/campaigns/:id/autofill-media', async (req, res) => {
  const campaignId = req.params.id;
  const overwrite = Boolean(req.body?.overwrite);
  const result = await autofillCampaignMedia(campaignId, overwrite);
  if (!result.ok) {
    return res.status(result.status || 400).json(result);
  }
  return res.json(result);
});

// n8n weekly audio briefing webhook
app.post('/api/n8n/audio-weekly', (req, res) => {
  const token = req.get('x-agent-token');
  const expected = process.env.AUDIO_INNOVATION_AGENT_TOKEN || 'studio-resonate-temp-2026';

  if (!token || token !== expected) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }

  const payload = req.body || {};
  const campaigns = Array.isArray(payload.campaigns) ? payload.campaigns : [];

  console.log('Received n8n weekly payload', {
    weekOf: payload.weekOf,
    campaignCount: payload.campaignCount,
    campaignsReceived: campaigns.length
  });

  // TODO: plug into your audio-innovation-agent flow here.
  // Example: queueWeeklyBriefing(payload);

  return res.status(200).json({
    ok: true,
    received: {
      weekOf: payload.weekOf || null,
      campaignCount: payload.campaignCount || campaigns.length
    }
  });
});

app.post('/api/internal/refresh', async (req, res) => {
  const token = req.get('x-agent-token');
  const expected = process.env.AUDIO_INNOVATION_AGENT_TOKEN || 'studio-resonate-temp-2026';

  if (!token || token !== expected) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }

  const threshold = Number(req.body?.threshold ?? DEFAULT_DISCOVERY_THRESHOLD);
  const autoApproveThreshold = req.body?.auto_approve_threshold;
  const parsedAutoApproveThreshold = Number.isFinite(Number(autoApproveThreshold))
    ? Number(autoApproveThreshold)
    : null;

  try {
    const result = await runScheduledRefresh({
      triggerType: 'scheduled',
      threshold: Number.isFinite(threshold) ? Math.max(0, Math.min(50, threshold)) : DEFAULT_DISCOVERY_THRESHOLD,
      autoApproveThreshold: parsedAutoApproveThreshold,
      overwriteMedia: Boolean(req.body?.overwrite_media)
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: 'refresh_failed',
      message: err instanceof Error ? err.message : 'Unknown error'
    });
  }
});

app.get('/api/analyst/leaderboard', (req, res) => {
  ensureAnalystData();
  const entity = req.query.entity === 'brand' ? 'brand' : 'agency';
  const verification = req.query.verification === 'all' ? 'all' : 'verified';
  const window = ['3y', '5y', 'all'].includes(req.query.window) ? req.query.window : 'all';
  const patternIds = req.query.pattern ? [req.query.pattern].filter(Boolean) : [];
  const profiles = buildAnalystProfiles({
    entity,
    verification,
    window,
    patternIds,
    mode: 'innovation'
  });

  res.json({
    entity,
    verification,
    window,
    criteria: summarizeCriteria({ mode: 'innovation', verification, window, patternIds }),
    generated_at: new Date().toISOString(),
    results: profiles
  });
});

app.get('/api/analyst/entity/:type/:slug', (req, res) => {
  ensureAnalystData();
  const type = req.params.type === 'brand' ? 'brand' : 'agency';
  const verification = req.query.verification === 'all' ? 'all' : 'verified';
  const window = ['3y', '5y', 'all'].includes(req.query.window) ? req.query.window : 'all';
  const patternIds = req.query.pattern ? [req.query.pattern].filter(Boolean) : [];
  const entity = getEntityDetail({
    type,
    slug: req.params.slug,
    verification,
    window,
    patternIds
  });

  if (!entity) {
    return res.status(404).json({ ok: false, error: 'Entity not found' });
  }

  res.json({
    ok: true,
    generated_at: new Date().toISOString(),
    entity
  });
});

app.post('/api/analyst/answer', async (req, res) => {
  ensureAnalystData();
  const payload = req.body || {};
  const questionType = payload.question_type;
  const config = ANALYST_QUESTION_TYPES[questionType];

  if (!config) {
    return res.status(400).json({
      ok: false,
      error: 'Unsupported question_type',
      supported_question_types: Object.keys(ANALYST_QUESTION_TYPES)
    });
  }

  const entity = payload.entity === 'brand' || payload.entity === 'agency'
    ? payload.entity
    : config.entity;
  const verification = payload.verification === 'all' ? 'all' : 'verified';
  const window = ['3y', '5y', 'all'].includes(payload.window) ? payload.window : 'all';
  const patternIds = [
    ...(Array.isArray(config.patternIds) ? config.patternIds : []),
    ...(payload.pattern ? [payload.pattern] : []),
    ...(Array.isArray(payload.pattern_ids) ? payload.pattern_ids : [])
  ].filter(Boolean);

  const criteriaMode = config.mode === 'dual' ? 'innovation' : config.mode;
  const primaryResults = buildAnalystProfiles({
    entity,
    verification,
    window,
    patternIds,
    mode: criteriaMode
  });

  let secondaryResults = [];
  if (config.mode === 'dual') {
    const consistent = buildAnalystProfiles({
      entity,
      verification,
      window,
      patternIds,
      mode: 'consistency'
    }).filter((profile) => profile.metrics.campaign_count >= 2);
    const experimental = buildAnalystProfiles({
      entity,
      verification,
      window,
      patternIds,
      mode: 'experimental'
    });
    secondaryResults = experimental;
    primaryResults.splice(0, primaryResults.length, ...consistent);
  }

  const responsePayload = {
    ok: true,
    question_type: questionType,
    interpreted_question: config.label,
    entity,
    window,
    verification,
    pattern_ids: [...new Set(patternIds)],
    criteria: summarizeCriteria({
      mode: config.mode === 'dual' ? 'consistency' : config.mode,
      verification,
      window,
      patternIds
    }),
    confidence_notes: primaryResults.length
      ? `Based on ${primaryResults[0].metrics.verified_campaign_count} verified campaigns for the leading result and ${primaryResults[0].metrics.confidence_label} source confidence.`
      : config.mode === 'dual'
        ? 'There is not enough repeated evidence in the current filtered set to rank consistency yet. Experimental leaders are still available below.'
        : 'No entities match the current filters yet.',
    primary_results: primaryResults.slice(0, 10),
    secondary_results: secondaryResults.slice(0, 10),
    generated_at: new Date().toISOString()
  };

  responsePayload.narrative_summary = await maybeGenerateClaudeNarrative(responsePayload);
  responsePayload.voice_script = buildVoiceScript(responsePayload);
  return res.json(responsePayload);
});

app.post('/api/admin/campaigns/autofill-media-all', async (req, res) => {
  const overwrite = Boolean(req.body?.overwrite);
  const result = await autofillAllCampaignMedia(overwrite);
  res.json(result);
});

app.get('/api/admin/scrape/candidates', (req, res) => {
  const rows = db.prepare(`
    SELECT *
    FROM scrape_candidates
    ORDER BY
      CASE status WHEN 'new' THEN 0 WHEN 'approved' THEN 1 WHEN 'dismissed' THEN 2 ELSE 3 END,
      raw_score DESC,
      discovered_at DESC
  `).all().map((row) => ({
    ...row,
    score_components: JSON.parse(row.score_components),
    inferred_pattern_ids: JSON.parse(row.inferred_pattern_ids),
    enrichment_payload: row.enrichment_payload ? JSON.parse(row.enrichment_payload) : null
  }));
  res.json(rows);
});

app.post('/api/admin/scrape/re-enrich', async (req, res) => {
  const threshold = Number(req.body?.threshold ?? DEFAULT_DISCOVERY_THRESHOLD);
  const boundedThreshold = Number.isFinite(threshold) ? Math.max(0, Math.min(50, threshold)) : DEFAULT_DISCOVERY_THRESHOLD;
  const applyDisposition = req.body?.apply_disposition !== false;

  try {
    const result = await reEnrichCandidates({
      threshold: boundedThreshold,
      applyDisposition
    });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: 'Re-enrichment failed',
      message: err instanceof Error ? err.message : 'Unknown error'
    });
  }
});

app.post('/api/admin/scrape/run', async (req, res) => {
  const threshold = Number(req.body?.threshold ?? DEFAULT_DISCOVERY_THRESHOLD);
  const boundedThreshold = Number.isFinite(threshold) ? Math.max(0, Math.min(50, threshold)) : DEFAULT_DISCOVERY_THRESHOLD;

  try {
    const result = await runScheduledRefresh({
      triggerType: 'manual',
      threshold: boundedThreshold,
      autoApproveThreshold: null,
      overwriteMedia: false
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: 'Scrape failed',
      message: err instanceof Error ? err.message : 'Unknown error'
    });
  }
});

app.post('/api/admin/scrape/candidates/:id/approve', (req, res) => {
  const candidateId = Number(req.params.id);
  const candidate = db.prepare(`
    SELECT *
    FROM scrape_candidates
    WHERE id = ?
  `).get(candidateId);

  if (!candidate) {
    return res.status(404).json({ ok: false, error: 'Candidate not found' });
  }

  if (candidate.status === 'approved') {
    return res.status(409).json({ ok: false, error: 'Candidate already approved' });
  }

  const candidatePatternIds = JSON.parse(candidate.inferred_pattern_ids || '[]');
  const candidateScoreComponents = JSON.parse(candidate.score_components || '{}');
  const payload = req.body || {};
  const name = payload.name || candidate.normalized_name || candidate.title;
  const id = slugify(name);
  const nowYear = new Date().getUTCFullYear();

  const exists = db.prepare('SELECT id FROM campaigns WHERE id = ?').get(id);
  if (exists) {
    return res.status(409).json({ ok: false, error: 'Campaign already exists; rename before approving' });
  }

  const scores = payload.scores || {
    novelty: Math.min(10, Math.max(1, Math.round(candidate.raw_score / 6))),
    audio_centrality: Math.min(10, Math.max(1, Math.round(((candidateScoreComponents.audio ?? 8)) / 2))),
    execution: 6,
    cultural_impact: Math.min(10, Math.max(1, Math.round(((candidateScoreComponents.buzz ?? 6)) / 2))),
    transferability: 6
  };

  db.prepare(`
    INSERT INTO campaigns (id, name, brand, agency, year, summary, scores, awards, verification_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    name,
    payload.brand || candidate.inferred_brand || 'Unknown',
    payload.agency || candidate.inferred_agency || 'Unknown',
    Number(payload.year || nowYear),
    payload.summary || candidate.summary || candidate.title,
    JSON.stringify(scores),
    JSON.stringify(payload.awards || []),
    payload.verification_status || 'unverified'
  );

  const insertPattern = db.prepare('INSERT OR IGNORE INTO campaign_patterns (campaign_id, pattern_id) VALUES (?, ?)');
  for (const patternId of (payload.pattern_ids || candidatePatternIds)) {
    insertPattern.run(id, patternId);
  }

  const sourceId = slugify(`${candidate.publisher}-${candidate.title}`);
  db.prepare(`
    INSERT OR IGNORE INTO sources (id, title, publisher, url, type)
    VALUES (?, ?, ?, ?, ?)
  `).run(sourceId, candidate.title, candidate.publisher, candidate.url, candidate.source_type || 'secondary');

  db.prepare(`
    INSERT OR IGNORE INTO campaign_sources (campaign_id, source_id)
    VALUES (?, ?)
  `).run(id, sourceId);

  db.prepare(`
    UPDATE scrape_candidates
    SET status = 'approved', reviewed_at = ?, review_notes = ?
    WHERE id = ?
  `).run(new Date().toISOString(), payload.review_notes || null, candidateId);

  markAnalystDataDirty();
  return res.json({ ok: true, campaign_id: id });
});

app.post('/api/admin/scrape/candidates/:id/dismiss', (req, res) => {
  const candidateId = Number(req.params.id);
  const payload = req.body || {};
  const result = db.prepare(`
    UPDATE scrape_candidates
    SET status = 'dismissed', reviewed_at = ?, review_notes = ?
    WHERE id = ?
  `).run(new Date().toISOString(), payload.review_notes || null, candidateId);

  if (!result.changes) {
    return res.status(404).json({ ok: false, error: 'Candidate not found' });
  }
  return res.json({ ok: true });
});

app.post('/api/admin/campaigns', (req, res) => {
  const payload = req.body || {};
  const id = payload.id ? slugify(payload.id) : slugify(payload.name || 'campaign');
  const campaign = {
    id,
    name: payload.name,
    brand: payload.brand,
    agency: payload.agency,
    year: Number(payload.year),
    summary: payload.summary,
    scores: JSON.stringify(payload.scores || {}),
    awards: JSON.stringify(payload.awards || []),
    verification_status: payload.verification_status || 'unverified',
    thumbnail_url: payload.thumbnail_url || null,
    brand_logo_url: payload.brand_logo_url || null,
    case_film_url: payload.case_film_url || null,
    deep_dive_url: payload.deep_dive_url || null,
    deep_dive_label: payload.deep_dive_label || null
  };

  db.prepare(`
    INSERT INTO campaigns (
      id, name, brand, agency, year, summary, scores, awards, verification_status,
      thumbnail_url, brand_logo_url, case_film_url, deep_dive_url, deep_dive_label
    )
    VALUES (
      @id, @name, @brand, @agency, @year, @summary, @scores, @awards, @verification_status,
      @thumbnail_url, @brand_logo_url, @case_film_url, @deep_dive_url, @deep_dive_label
    )
  `).run(campaign);

  const patternIds = payload.pattern_ids || [];
  const insertCampaignPattern = db.prepare(`
    INSERT INTO campaign_patterns (campaign_id, pattern_id)
    VALUES (?, ?)
  `);
  for (const patternId of patternIds) {
    insertCampaignPattern.run(id, patternId);
  }

  markAnalystDataDirty();
  res.json({ ok: true, id });
});

app.put('/api/admin/campaigns/:id', (req, res) => {
  const payload = req.body || {};
  const id = req.params.id;

  db.prepare(`
    UPDATE campaigns
    SET name = @name,
        brand = @brand,
        agency = @agency,
        year = @year,
        summary = @summary,
        scores = @scores,
        awards = @awards,
        verification_status = @verification_status,
        thumbnail_url = @thumbnail_url,
        brand_logo_url = @brand_logo_url,
        case_film_url = @case_film_url,
        deep_dive_url = @deep_dive_url,
        deep_dive_label = @deep_dive_label
    WHERE id = @id
  `).run({
    id,
    name: payload.name,
    brand: payload.brand,
    agency: payload.agency,
    year: Number(payload.year),
    summary: payload.summary,
    scores: JSON.stringify(payload.scores || {}),
    awards: JSON.stringify(payload.awards || []),
    verification_status: payload.verification_status || 'unverified',
    thumbnail_url: payload.thumbnail_url || null,
    brand_logo_url: payload.brand_logo_url || null,
    case_film_url: payload.case_film_url || null,
    deep_dive_url: payload.deep_dive_url || null,
    deep_dive_label: payload.deep_dive_label || null
  });

  db.prepare(`DELETE FROM campaign_patterns WHERE campaign_id = ?`).run(id);
  const insertCampaignPattern = db.prepare(`
    INSERT INTO campaign_patterns (campaign_id, pattern_id)
    VALUES (?, ?)
  `);
  for (const patternId of payload.pattern_ids || []) {
    insertCampaignPattern.run(id, patternId);
  }

  markAnalystDataDirty();
  res.json({ ok: true });
});

app.delete('/api/admin/campaigns/:id', (req, res) => {
  const id = req.params.id;
  db.prepare(`DELETE FROM campaign_patterns WHERE campaign_id = ?`).run(id);
  db.prepare(`DELETE FROM campaign_sources WHERE campaign_id = ?`).run(id);
  db.prepare(`DELETE FROM campaigns WHERE id = ?`).run(id);
  markAnalystDataDirty();
  res.json({ ok: true });
});

app.post('/api/admin/patterns', (req, res) => {
  const payload = req.body || {};
  const id = payload.id ? slugify(payload.id) : slugify(payload.name || 'pattern');
  db.prepare(`
    INSERT INTO patterns (id, name, definition, ingredients, examples, risks)
    VALUES (@id, @name, @definition, @ingredients, @examples, @risks)
  `).run({
    id,
    name: payload.name,
    definition: payload.definition,
    ingredients: JSON.stringify(payload.ingredients || []),
    examples: JSON.stringify(payload.examples || []),
    risks: JSON.stringify(payload.risks || [])
  });
  markAnalystDataDirty();
  res.json({ ok: true, id });
});

app.put('/api/admin/patterns/:id', (req, res) => {
  const payload = req.body || {};
  db.prepare(`
    UPDATE patterns
    SET name = @name,
        definition = @definition,
        ingredients = @ingredients,
        examples = @examples,
        risks = @risks
    WHERE id = @id
  `).run({
    id: req.params.id,
    name: payload.name,
    definition: payload.definition,
    ingredients: JSON.stringify(payload.ingredients || []),
    examples: JSON.stringify(payload.examples || []),
    risks: JSON.stringify(payload.risks || [])
  });
  markAnalystDataDirty();
  res.json({ ok: true });
});

app.delete('/api/admin/patterns/:id', (req, res) => {
  const id = req.params.id;
  db.prepare(`DELETE FROM campaign_patterns WHERE pattern_id = ?`).run(id);
  db.prepare(`DELETE FROM patterns WHERE id = ?`).run(id);
  markAnalystDataDirty();
  res.json({ ok: true });
});

app.post('/api/admin/sources', (req, res) => {
  const payload = req.body || {};
  const sourceId = payload.id ? slugify(payload.id) : slugify(`${payload.publisher || 'source'}-${payload.title || 'reference'}`);
  db.prepare(`
    INSERT OR IGNORE INTO sources (id, title, publisher, url, type)
    VALUES (@id, @title, @publisher, @url, @type)
  `).run({
    id: sourceId,
    title: payload.title,
    publisher: payload.publisher,
    url: payload.url || null,
    type: payload.type || 'secondary'
  });

  if (payload.campaign_id) {
    db.prepare(`
      INSERT OR IGNORE INTO campaign_sources (campaign_id, source_id)
    VALUES (?, ?)
    `).run(payload.campaign_id, sourceId);

    // Keep campaign deep-dive pointer populated as sources are added.
    const campaign = db.prepare(`
      SELECT id, deep_dive_url
      FROM campaigns
      WHERE id = ?
    `).get(payload.campaign_id);
    if (campaign && !campaign.deep_dive_url) {
      autofillCampaignMedia(payload.campaign_id, false).catch(() => {});
    }
  }

  markAnalystDataDirty();
  res.json({ ok: true, id: sourceId });
});

app.delete('/api/admin/sources/:id', (req, res) => {
  const id = req.params.id;
  db.prepare(`DELETE FROM campaign_sources WHERE source_id = ?`).run(id);
  db.prepare(`DELETE FROM sources WHERE id = ?`).run(id);
  markAnalystDataDirty();
  res.json({ ok: true });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(process.cwd(), 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Audio Innovation Agent running at http://localhost:${PORT}`);
  try {
    ensureAnalystData();
  } catch (err) {
    console.error('[analyst] failed to build initial profiles', err instanceof Error ? err.message : err);
  }
  if (mediaAutofillEnabled) {
    runBackgroundMediaAutofill('startup');
    if (Number.isFinite(mediaAutofillIntervalHours) && mediaAutofillIntervalHours > 0) {
      setInterval(() => {
        runBackgroundMediaAutofill('interval');
      }, mediaAutofillIntervalHours * 60 * 60 * 1000);
    }
  }
});
