import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';
import { DEFAULT_DISCOVERY_THRESHOLD } from '../ingestion/config.js';
import { ensureIngestionTables } from '../ingestion/db.js';
import { runScrape } from './scraper.js';

const dbPath = process.env.DB_PATH || path.join(process.cwd(), 'db', 'audio.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

ensureIngestionTables(db);

const thresholdArg = Number(process.argv[2]);
const threshold = Number.isFinite(thresholdArg) ? thresholdArg : DEFAULT_DISCOVERY_THRESHOLD;

const result = await runScrape({ db, threshold });
console.log(JSON.stringify(result, null, 2));
db.close();
