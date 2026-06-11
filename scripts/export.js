import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

const root = process.cwd();
const dbPath = process.env.DB_PATH || path.join(root, 'db', 'audio.db');
const outputPath = path.join(root, 'data', 'library_export.md');

const db = new Database(dbPath, { readonly: true });

const campaigns = db.prepare(`
  SELECT id, name, brand, agency, year, summary, scores, awards, verification_status
  FROM campaigns
  ORDER BY year DESC, name ASC
`).all();

let out = '# Audio Innovation Library Export\n\n';

for (const c of campaigns) {
  const scores = JSON.parse(c.scores);
  const awards = JSON.parse(c.awards);
  out += `## ${c.name} (${c.year})\n`;
  out += `- Brand: ${c.brand}\n`;
  out += `- Agency: ${c.agency}\n`;
  out += `- Status: ${c.verification_status}\n`;
  out += `- Awards: ${awards.join(' · ') || '—'}\n`;
  out += `- Scores: Novelty ${scores.novelty}, Audio ${scores.audio_centrality}, Execution ${scores.execution}, Impact ${scores.cultural_impact}, Transfer ${scores.transferability}\n`;
  out += `- Summary: ${c.summary}\n\n`;
}

fs.writeFileSync(outputPath, out, 'utf-8');
console.log(`Exported to ${outputPath}`);
