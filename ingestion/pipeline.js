import {
  DEFAULT_DISCOVERY_THRESHOLD,
  loadScrapeSources
} from './config.js';
import { buildInsertCandidateStatement } from './db.js';
import { hasExistingCandidate, hydrateDedupeState, markCandidateSeen } from './dedupe.js';
import { enrichCandidate } from './enrichment.js';
import { blendDiscoveryAndNoveltyScore, isAudioRelevant, likelyCampaignTitle, scoreCandidate } from './scoring.js';
import { scrapeHtmlSource } from './scrapers/html.js';
import { buildRedditRequestInit, scrapeRedditSource } from './scrapers/reddit.js';
import { scrapeRssSource } from './scrapers/rss.js';

const SOURCE_HANDLERS = {
  rss: scrapeRssSource,
  html: scrapeHtmlSource,
  reddit: scrapeRedditSource
};

const buildRequestInit = (source) => {
  if (source.type === 'reddit') {
    return buildRedditRequestInit(source);
  }

  return {
    headers: {
      'User-Agent': 'AudioInnovationAgent/1.0 (+internal research crawler)'
    }
  };
};

const fetchSourceBody = async (source) => {
  const res = await fetch(source.url, buildRequestInit(source));
  if (!res.ok) {
    throw new Error(`fetch failed with status ${res.status}`);
  }
  return res.text();
};

const parseSourceItems = ({ source, body }) => {
  const handler = SOURCE_HANDLERS[source.type];
  if (!handler) {
    return [];
  }
  return handler({ source, body });
};

const createSourceSummary = (source) => ({
  source_id: source.id,
  publisher: source.publisher,
  type: source.type,
  fetched: false,
  fetch_error: null,
  raw_items: 0,
  audio_relevant_items: 0,
  below_threshold: 0,
  skipped_existing: 0,
  skipped_non_novel: 0,
  inserted: 0,
  max_score: 0
});

export const runIngestionPipeline = async ({
  db,
  threshold = DEFAULT_DISCOVERY_THRESHOLD,
  maxPerSource = 30
} = {}) => {
  const sources = loadScrapeSources();
  const dedupeState = hydrateDedupeState(db);
  const insertCandidate = buildInsertCandidateStatement(db);
  const enrichmentFloor = Math.max(16, threshold - 4);

  let fetched = 0;
  let evaluated = 0;
  let inserted = 0;
  let skippedExisting = 0;
  let skippedNonNovel = 0;
  let belowThreshold = 0;
  let audioRelevant = 0;
  const insertedIds = [];
  const sourceSummaries = [];

  for (const source of sources) {
    const sourceSummary = createSourceSummary(source);
    sourceSummaries.push(sourceSummary);

    let body = '';
    try {
      body = await fetchSourceBody(source);
      fetched += 1;
      sourceSummary.fetched = true;
    } catch (error) {
      sourceSummary.fetch_error = error instanceof Error ? error.message : 'fetch failed';
      continue;
    }

    const rawItems = parseSourceItems({ source, body });
    sourceSummary.raw_items = rawItems.length;

    const relevantItems = rawItems
      .filter((item) => isAudioRelevant(item.title, item.description))
      .slice(0, maxPerSource);

    sourceSummary.audio_relevant_items = relevantItems.length;
    audioRelevant += relevantItems.length;

    for (const item of relevantItems) {
      evaluated += 1;

      const normalizedName = likelyCampaignTitle(item.title);
      const scoring = scoreCandidate({
        title: item.title,
        description: item.description,
        sourceType: source.source_type || source.type,
        url: item.url
      });

      if (scoring.total < enrichmentFloor) {
        belowThreshold += 1;
        sourceSummary.below_threshold += 1;
        sourceSummary.max_score = Math.max(sourceSummary.max_score, scoring.total);
        continue;
      }

      const enrichment = await enrichCandidate({
        item: {
          ...item,
          normalizedName,
          publisher: source.publisher,
          sourceType: source.source_type || source.type
        },
        scoring,
        patternIds: scoring.patternIds
      });

      const patternIds = (enrichment.matched_pattern_ids?.length ? enrichment.matched_pattern_ids : scoring.patternIds)
        .filter(Boolean);
      const blendedScore = blendDiscoveryAndNoveltyScore({
        discoveryScore: scoring.total,
        noveltyScore: enrichment.novelty_score
      });

      sourceSummary.max_score = Math.max(sourceSummary.max_score, blendedScore);

      if (!enrichment.is_audio_advertising || !enrichment.should_queue) {
        skippedNonNovel += 1;
        sourceSummary.skipped_non_novel += 1;
        continue;
      }

      if (hasExistingCandidate({
        dedupeState,
        title: item.title,
        normalizedName,
        url: item.url,
        campaignKey: enrichment.campaign_key
      })) {
        skippedExisting += 1;
        sourceSummary.skipped_existing += 1;
        continue;
      }

      if (blendedScore < threshold) {
        belowThreshold += 1;
        sourceSummary.below_threshold += 1;
        continue;
      }

      const info = {
        title: item.title,
        normalized_name: enrichment.campaign_name || normalizedName,
        publisher: source.publisher,
        source_id: source.id,
        source_type: source.source_type || 'secondary',
        url: item.url,
        summary: enrichment.summary || item.description || '',
        raw_score: blendedScore,
        score_components: JSON.stringify({
          ...scoring.components,
          novelty_score: enrichment.novelty_score,
          blended_score: blendedScore
        }),
        threshold_at_ingest: threshold,
        inferred_pattern_ids: JSON.stringify(patternIds),
        campaign_key: enrichment.campaign_key,
        inferred_brand: enrichment.brand,
        inferred_agency: enrichment.agency,
        audio_mechanic: enrichment.audio_mechanic,
        novelty_score: enrichment.novelty_score,
        novelty_reason: enrichment.novelty_reason,
        enrichment_confidence: enrichment.confidence,
        enrichment_method: enrichment.enrichment_method,
        enrichment_payload: JSON.stringify(enrichment),
        discovered_at: new Date().toISOString()
      };

      const result = insertCandidate.run(info);
      inserted += 1;
      sourceSummary.inserted += 1;
      insertedIds.push(result.lastInsertRowid);
      markCandidateSeen({
        dedupeState,
        title: item.title,
        normalizedName: enrichment.campaign_name || normalizedName,
        url: item.url,
        campaignKey: enrichment.campaign_key
      });
    }
  }

  return {
    fetched_sources: fetched,
    attempted_sources: sources.length,
    failed_sources: sourceSummaries.filter((summary) => !summary.fetched).length,
    evaluated_items: evaluated,
    audio_relevant_items: audioRelevant,
    inserted_candidates: inserted,
    skipped_existing: skippedExisting,
    skipped_non_novel: skippedNonNovel,
    below_threshold: belowThreshold,
    threshold,
    inserted_ids: insertedIds,
    source_summaries: sourceSummaries
  };
};
