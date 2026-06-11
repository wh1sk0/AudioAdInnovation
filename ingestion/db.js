const hasColumn = (db, tableName, columnName) => {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return columns.some((column) => column.name === columnName);
};

const ensureColumn = (db, tableName, columnName, definition) => {
  if (!hasColumn(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
};

export const ensureIngestionTables = (db) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scrape_candidates (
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
      status TEXT NOT NULL DEFAULT 'new',
      discovered_at TEXT NOT NULL,
      reviewed_at TEXT,
      review_notes TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_scrape_candidates_title_url
      ON scrape_candidates (title, IFNULL(url, ''));
    CREATE INDEX IF NOT EXISTS idx_scrape_candidates_status
      ON scrape_candidates (status);
  `);

  ensureColumn(db, 'scrape_candidates', 'campaign_key', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'inferred_brand', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'inferred_agency', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'audio_mechanic', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'novelty_score', 'INTEGER');
  ensureColumn(db, 'scrape_candidates', 'novelty_reason', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'enrichment_confidence', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'enrichment_method', 'TEXT');
  ensureColumn(db, 'scrape_candidates', 'enrichment_payload', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_scrape_candidates_campaign_key
      ON scrape_candidates (campaign_key);
  `);
};

export const buildInsertCandidateStatement = (db) => db.prepare(`
  INSERT INTO scrape_candidates (
    title, normalized_name, publisher, source_id, source_type, url, summary,
    raw_score, score_components, threshold_at_ingest, inferred_pattern_ids,
    campaign_key, inferred_brand, inferred_agency, audio_mechanic, novelty_score,
    novelty_reason, enrichment_confidence, enrichment_method, enrichment_payload,
    status, discovered_at
  ) VALUES (
    @title, @normalized_name, @publisher, @source_id, @source_type, @url, @summary,
    @raw_score, @score_components, @threshold_at_ingest, @inferred_pattern_ids,
    @campaign_key, @inferred_brand, @inferred_agency, @audio_mechanic, @novelty_score,
    @novelty_reason, @enrichment_confidence, @enrichment_method, @enrichment_payload,
    'new', @discovered_at
  )
`);
