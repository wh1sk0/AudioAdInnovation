const slugify = (value = '') => value
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/(^-|-$)+/g, '')
  .slice(0, 80);

export const buildCandidateKey = ({ title, url }) => `${(title || '').toLowerCase()}|${(url || '').toLowerCase()}`;

export const deriveCampaignKey = ({ brand, name }) => `${slugify(brand || 'unknown-brand')}__${slugify(name || 'unknown-campaign')}`;

export const hydrateDedupeState = (db) => {
  const existingCampaignRows = db.prepare('SELECT brand, name FROM campaigns').all();
  const existingCampaignKeys = new Set(existingCampaignRows.map((row) => deriveCampaignKey(row)));
  const existingCampaignNames = new Set(existingCampaignRows.map((row) => row.name.toLowerCase()));

  const existingCandidateRows = db.prepare('SELECT title, url, campaign_key FROM scrape_candidates').all();
  const existingCandidates = new Set(existingCandidateRows.map((row) => buildCandidateKey(row)));
  const existingCandidateCampaignKeys = new Set(existingCandidateRows.map((row) => row.campaign_key).filter(Boolean));

  return {
    existingCampaignNames,
    existingCampaignKeys,
    existingCandidates,
    existingCandidateCampaignKeys
  };
};

export const hasExistingCandidate = ({ dedupeState, title, normalizedName, url, campaignKey }) => (
  dedupeState.existingCandidates.has(buildCandidateKey({ title, url }))
  || dedupeState.existingCampaignNames.has((normalizedName || '').toLowerCase())
  || (campaignKey && (dedupeState.existingCampaignKeys.has(campaignKey) || dedupeState.existingCandidateCampaignKeys.has(campaignKey)))
);

export const markCandidateSeen = ({ dedupeState, title, normalizedName, url, campaignKey }) => {
  dedupeState.existingCandidates.add(buildCandidateKey({ title, url }));
  if (normalizedName) {
    dedupeState.existingCampaignNames.add(normalizedName.toLowerCase());
  }
  if (campaignKey) {
    dedupeState.existingCandidateCampaignKeys.add(campaignKey);
  }
};
