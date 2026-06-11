import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

const root = process.cwd();
const dbPath = process.env.DB_PATH || path.join(root, 'db', 'audio.db');
const patternsPath = path.join(root, 'data', 'patterns.json');
const campaignsPath = path.join(root, 'data', 'campaigns.json');
const sourcesPath = path.join(root, 'data', 'sources.json');
const campaignSourcesPath = path.join(root, 'data', 'campaign_sources.json');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const patterns = JSON.parse(fs.readFileSync(patternsPath, 'utf-8'));
const campaigns = JSON.parse(fs.readFileSync(campaignsPath, 'utf-8'));
const sources = JSON.parse(fs.readFileSync(sourcesPath, 'utf-8'));
const campaignSources = JSON.parse(fs.readFileSync(campaignSourcesPath, 'utf-8'));

if (fs.existsSync(dbPath)) {
  fs.unlinkSync(dbPath);
}

const db = new Database(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE patterns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    definition TEXT NOT NULL,
    ingredients TEXT NOT NULL,
    examples TEXT NOT NULL,
    risks TEXT NOT NULL
  );
  CREATE TABLE campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand TEXT NOT NULL,
    agency TEXT NOT NULL,
    year INTEGER NOT NULL,
    summary TEXT NOT NULL,
    scores TEXT NOT NULL,
    awards TEXT NOT NULL,
    verification_status TEXT NOT NULL,
    thumbnail_url TEXT,
    brand_logo_url TEXT,
    case_film_url TEXT,
    deep_dive_url TEXT,
    deep_dive_label TEXT
  );
  CREATE TABLE campaign_patterns (
    campaign_id TEXT NOT NULL,
    pattern_id TEXT NOT NULL,
    PRIMARY KEY (campaign_id, pattern_id),
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
    FOREIGN KEY (pattern_id) REFERENCES patterns(id)
  );
  CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    publisher TEXT NOT NULL,
    url TEXT,
    type TEXT NOT NULL
  );
  CREATE TABLE campaign_sources (
    campaign_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    PRIMARY KEY (campaign_id, source_id),
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
    FOREIGN KEY (source_id) REFERENCES sources(id)
  );
  CREATE TABLE scrape_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    publisher TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    url TEXT,
    summary TEXT,
    raw_score INTEGER NOT NULL,
    score_components TEXT NOT NULL,
    threshold_at_ingest INTEGER NOT NULL,
    inferred_pattern_ids TEXT NOT NULL,
    campaign_key TEXT,
    inferred_brand TEXT,
    inferred_agency TEXT,
    audio_mechanic TEXT,
    novelty_score INTEGER,
    novelty_reason TEXT,
    enrichment_confidence TEXT,
    enrichment_method TEXT,
    enrichment_payload TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    discovered_at TEXT NOT NULL,
    reviewed_at TEXT,
    review_notes TEXT
  );
  CREATE TABLE entity_profiles (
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
  CREATE TABLE entity_campaign_rollups (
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
  CREATE TABLE entity_aliases (
    entity_type TEXT NOT NULL,
    entity_key TEXT NOT NULL,
    alias TEXT NOT NULL,
    PRIMARY KEY (entity_type, alias)
  );
`);

const insertPattern = db.prepare(`
  INSERT INTO patterns (id, name, definition, ingredients, examples, risks)
  VALUES (@id, @name, @definition, @ingredients, @examples, @risks)
`);

const insertCampaign = db.prepare(`
  INSERT INTO campaigns (
    id, name, brand, agency, year, summary, scores, awards, verification_status,
    thumbnail_url, brand_logo_url, case_film_url, deep_dive_url, deep_dive_label
  )
  VALUES (
    @id, @name, @brand, @agency, @year, @summary, @scores, @awards, @verification_status,
    @thumbnail_url, @brand_logo_url, @case_film_url, @deep_dive_url, @deep_dive_label
  )
`);

const insertCampaignPattern = db.prepare(`
  INSERT INTO campaign_patterns (campaign_id, pattern_id)
  VALUES (?, ?)
`);

const insertSource = db.prepare(`
  INSERT INTO sources (id, title, publisher, url, type)
  VALUES (@id, @title, @publisher, @url, @type)
`);

const insertCampaignSource = db.prepare(`
  INSERT INTO campaign_sources (campaign_id, source_id)
  VALUES (?, ?)
`);

const insertPatternsTxn = db.transaction((rows) => {
  for (const row of rows) {
    insertPattern.run({
      ...row,
      ingredients: JSON.stringify(row.ingredients),
      examples: JSON.stringify(row.examples),
      risks: JSON.stringify(row.risks)
    });
  }
});

const insertCampaignsTxn = db.transaction((rows) => {
  for (const row of rows) {
    insertCampaign.run({
      ...row,
      scores: JSON.stringify(row.scores),
      awards: JSON.stringify(row.awards),
      thumbnail_url: row.thumbnail_url || null,
      brand_logo_url: row.brand_logo_url || null,
      case_film_url: row.case_film_url || null,
      deep_dive_url: row.deep_dive_url || null,
      deep_dive_label: row.deep_dive_label || null
    });
    for (const patternId of row.patterns || []) {
      insertCampaignPattern.run(row.id, patternId);
    }
  }
});

insertPatternsTxn(patterns);
insertCampaignsTxn(campaigns);

const insertSourcesTxn = db.transaction((rows) => {
  for (const row of rows) {
    insertSource.run(row);
  }
});

const insertCampaignSourcesTxn = db.transaction((rows) => {
  for (const row of rows) {
    insertCampaignSource.run(row.campaign_id, row.source_id);
  }
});

insertSourcesTxn(sources);
insertCampaignSourcesTxn(campaignSources);

db.close();

console.log(`Seeded ${patterns.length} patterns, ${campaigns.length} campaigns, and ${sources.length} sources.`);
