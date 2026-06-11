const campaignSelect = document.getElementById('campaignSelect');
const campaignForm = document.getElementById('campaignForm');
const campaignId = document.getElementById('campaignId');
const campaignName = document.getElementById('campaignName');
const campaignBrand = document.getElementById('campaignBrand');
const campaignAgency = document.getElementById('campaignAgency');
const campaignYear = document.getElementById('campaignYear');
const campaignSummary = document.getElementById('campaignSummary');
const campaignThumbnailUrl = document.getElementById('campaignThumbnailUrl');
const campaignBrandLogoUrl = document.getElementById('campaignBrandLogoUrl');
const campaignCaseFilmUrl = document.getElementById('campaignCaseFilmUrl');
const campaignDeepDiveUrl = document.getElementById('campaignDeepDiveUrl');
const campaignDeepDiveLabel = document.getElementById('campaignDeepDiveLabel');
const campaignAwards = document.getElementById('campaignAwards');
const campaignVerification = document.getElementById('campaignVerification');
const campaignPatterns = document.getElementById('campaignPatterns');
const scoreNovelty = document.getElementById('scoreNovelty');
const scoreAudio = document.getElementById('scoreAudio');
const scoreExecution = document.getElementById('scoreExecution');
const scoreImpact = document.getElementById('scoreImpact');
const scoreTransfer = document.getElementById('scoreTransfer');
const newCampaignBtn = document.getElementById('newCampaign');
const deleteCampaignBtn = document.getElementById('deleteCampaign');
const autoFillMediaBtn = document.getElementById('autoFillMediaBtn');
const forceRefreshMediaBtn = document.getElementById('forceRefreshMediaBtn');
const autoFillAllMediaBtn = document.getElementById('autoFillAllMediaBtn');
const mediaAutofillStatus = document.getElementById('mediaAutofillStatus');

const sourceList = document.getElementById('sourceList');
const sourceForm = document.getElementById('sourceForm');
const sourceTitle = document.getElementById('sourceTitle');
const sourcePublisher = document.getElementById('sourcePublisher');
const sourceUrl = document.getElementById('sourceUrl');
const sourceType = document.getElementById('sourceType');

const patternForm = document.getElementById('patternForm');
const patternName = document.getElementById('patternName');
const patternDefinition = document.getElementById('patternDefinition');
const patternIngredients = document.getElementById('patternIngredients');
const patternExamples = document.getElementById('patternExamples');
const patternRisks = document.getElementById('patternRisks');
const scrapeThreshold = document.getElementById('scrapeThreshold');
const runScrapeBtn = document.getElementById('runScrapeBtn');
const reEnrichBtn = document.getElementById('reEnrichBtn');
const scrapeSummary = document.getElementById('scrapeSummary');
const candidateList = document.getElementById('candidateList');

let campaigns = [];
let patterns = [];
let candidates = [];

const fetchJson = async (url, options) => {
  const res = await fetch(url, options);
  if (!res.ok) {
    const message = await res.text();
    throw new Error(message || 'Request failed');
  }
  return res.json();
};

const loadData = async () => {
  campaigns = await fetchJson('/api/admin/campaigns');
  patterns = await fetchJson('/api/patterns');
  candidates = await fetchJson('/api/admin/scrape/candidates');
  renderCampaignSelect();
  renderPatternOptions();
  renderCandidates();
  if (campaigns.length) {
    selectCampaign(campaigns[0].id);
  } else {
    resetCampaignForm();
  }
};

const renderCampaignSelect = () => {
  campaignSelect.innerHTML = '';
  campaigns.forEach((campaign) => {
    const opt = document.createElement('option');
    opt.value = campaign.id;
    opt.textContent = `${campaign.name} (${campaign.year})`;
    campaignSelect.appendChild(opt);
  });
};

const renderPatternOptions = () => {
  campaignPatterns.innerHTML = '';
  patterns.forEach((pattern) => {
    const opt = document.createElement('option');
    opt.value = pattern.id;
    opt.textContent = pattern.name;
    campaignPatterns.appendChild(opt);
  });
};

const selectCampaign = (id) => {
  const campaign = campaigns.find(c => c.id === id);
  if (!campaign) return;
  campaignId.value = campaign.id;
  campaignName.value = campaign.name;
  campaignBrand.value = campaign.brand;
  campaignAgency.value = campaign.agency;
  campaignYear.value = campaign.year;
  campaignSummary.value = campaign.summary;
  campaignThumbnailUrl.value = campaign.thumbnail_url || '';
  campaignBrandLogoUrl.value = campaign.brand_logo_url || '';
  campaignCaseFilmUrl.value = campaign.case_film_url || '';
  campaignDeepDiveUrl.value = campaign.deep_dive_url || '';
  campaignDeepDiveLabel.value = campaign.deep_dive_label || '';
  campaignAwards.value = (campaign.awards || []).join(', ');
  campaignVerification.value = campaign.verification_status || 'unverified';
  scoreNovelty.value = campaign.scores?.novelty ?? 0;
  scoreAudio.value = campaign.scores?.audio_centrality ?? 0;
  scoreExecution.value = campaign.scores?.execution ?? 0;
  scoreImpact.value = campaign.scores?.cultural_impact ?? 0;
  scoreTransfer.value = campaign.scores?.transferability ?? 0;

  const selectedPatterns = new Set((campaign.patterns || []).map(p => p.id));
  Array.from(campaignPatterns.options).forEach((opt) => {
    opt.selected = selectedPatterns.has(opt.value);
  });

  renderSources(campaign.sources || []);
};

const renderSources = (sources) => {
  sourceList.innerHTML = '';
  if (!sources.length) {
    sourceList.innerHTML = '<p>No sources linked.</p>';
    return;
  }
  sources.forEach((source) => {
    const row = document.createElement('div');
    row.className = 'source-row';
    row.innerHTML = `
      <div>
        <strong>${source.publisher}</strong> — ${source.title} (${source.type})
        ${source.url ? `<div><a href="${source.url}" target="_blank" rel="noreferrer">${source.url}</a></div>` : ''}
      </div>
      <button data-id="${source.id}" class="danger">Remove</button>
    `;
    row.querySelector('button').addEventListener('click', async () => {
      await fetchJson(`/api/admin/sources/${source.id}`, { method: 'DELETE' });
      await refreshCampaigns();
    });
    sourceList.appendChild(row);
  });
};

const resetCampaignForm = () => {
  campaignId.value = '';
  campaignName.value = '';
  campaignBrand.value = '';
  campaignAgency.value = '';
  campaignYear.value = '';
  campaignSummary.value = '';
  campaignThumbnailUrl.value = '';
  campaignBrandLogoUrl.value = '';
  campaignCaseFilmUrl.value = '';
  campaignDeepDiveUrl.value = '';
  campaignDeepDiveLabel.value = '';
  campaignAwards.value = '';
  campaignVerification.value = 'unverified';
  scoreNovelty.value = 0;
  scoreAudio.value = 0;
  scoreExecution.value = 0;
  scoreImpact.value = 0;
  scoreTransfer.value = 0;
  Array.from(campaignPatterns.options).forEach((opt) => { opt.selected = false; });
  sourceList.innerHTML = '<p>No sources linked.</p>';
};

const refreshCampaigns = async () => {
  campaigns = await fetchJson('/api/admin/campaigns');
  renderCampaignSelect();
  if (campaignId.value) {
    selectCampaign(campaignId.value);
  } else if (campaigns.length) {
    selectCampaign(campaigns[0].id);
  }
};

const refreshCandidates = async () => {
  candidates = await fetchJson('/api/admin/scrape/candidates');
  renderCandidates();
};

const renderScrapeDiagnostics = (result) => {
  const summary = result.summary || {};
  const sourceSummaries = summary.source_summaries || result.scrape?.source_summaries || [];
  const topSources = sourceSummaries
    .slice()
    .sort((a, b) => (b.inserted + b.audio_relevant_items) - (a.inserted + a.audio_relevant_items))
    .slice(0, 5);

  const detailHtml = topSources.length
    ? `<div class="scrape-diagnostics">${topSources.map((source) => `
        <div class="scrape-diagnostic-row">
          <strong>${source.publisher}</strong>
          <span>${source.inserted} added</span>
          <span>${source.audio_relevant_items} relevant</span>
          <span>max ${source.max_score}/50</span>
          ${source.fetch_error ? `<span>error: ${source.fetch_error}</span>` : ''}
        </div>
      `).join('')}</div>`
    : '';

  scrapeSummary.innerHTML = `
    <div>Fetched ${summary.fetched_sources ?? result.scrape?.fetched_sources ?? 0}/${summary.attempted_sources ?? result.scrape?.attempted_sources ?? 0} sources, evaluated ${summary.evaluated_items ?? result.scrape?.evaluated_items ?? 0} items, added ${summary.inserted_candidates ?? result.scrape?.inserted_candidates ?? 0} candidates.</div>
    <div>${summary.below_threshold ?? result.scrape?.below_threshold ?? 0} items fell below threshold and ${summary.skipped_non_novel ?? result.scrape?.skipped_non_novel ?? 0} were rejected as weak audio-innovation signals.</div>
    ${detailHtml}
  `;
};

const renderCandidates = () => {
  candidateList.innerHTML = '';
  const newCandidates = candidates.filter((c) => c.status === 'new');
  if (!newCandidates.length) {
    candidateList.innerHTML = '<p>No new candidates in queue.</p>';
    return;
  }

  newCandidates.forEach((candidate) => {
    const card = document.createElement('div');
    card.className = 'candidate-card';
    const patternText = (candidate.inferred_pattern_ids || []).join(', ') || 'None';
    const sourceLink = candidate.url
      ? `<a href="${candidate.url}" target="_blank" rel="noreferrer">${candidate.url}</a>`
      : 'No URL';
    card.innerHTML = `
      <h3>${candidate.normalized_name}</h3>
      <p>${candidate.summary || candidate.title}</p>
      <div class="candidate-meta">
        <span>${candidate.publisher}</span>
        <span>Score ${candidate.raw_score}/50</span>
        <span>Novelty ${candidate.novelty_score ?? '-'} / 5</span>
        <span>${candidate.source_type}</span>
      </div>
      <div class="candidate-patterns">Patterns: ${patternText}</div>
      <div class="candidate-patterns">${candidate.inferred_brand ? `Brand: ${candidate.inferred_brand}` : 'Brand: unknown'}${candidate.inferred_agency ? ` · Agency: ${candidate.inferred_agency}` : ''}${candidate.audio_mechanic ? ` · Mechanic: ${candidate.audio_mechanic}` : ''}</div>
      ${candidate.novelty_reason ? `<div class="candidate-patterns">Why it made the queue: ${candidate.novelty_reason}</div>` : ''}
      <div class="candidate-link">${sourceLink}</div>
      <div class="form-actions">
        <button type="button" data-action="approve">Approve</button>
        <button type="button" class="danger" data-action="dismiss">Dismiss</button>
      </div>
    `;

    const [approveBtn, dismissBtn] = card.querySelectorAll('button');
    approveBtn.addEventListener('click', async () => {
      await fetchJson(`/api/admin/scrape/candidates/${candidate.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: candidate.normalized_name,
          summary: candidate.summary || candidate.title,
          brand: candidate.inferred_brand || undefined,
          agency: candidate.inferred_agency || undefined,
          pattern_ids: candidate.inferred_pattern_ids || [],
          verification_status: 'unverified'
        })
      });
      await refreshCampaigns();
      await refreshCandidates();
    });

    dismissBtn.addEventListener('click', async () => {
      await fetchJson(`/api/admin/scrape/candidates/${candidate.id}/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ review_notes: 'Dismissed from admin queue' })
      });
      await refreshCandidates();
    });

    candidateList.appendChild(card);
  });
};

campaignSelect.addEventListener('change', (e) => {
  selectCampaign(e.target.value);
});

newCampaignBtn.addEventListener('click', () => {
  campaignSelect.value = '';
  resetCampaignForm();
});

deleteCampaignBtn.addEventListener('click', async () => {
  if (!campaignId.value) return;
  if (!confirm('Delete this campaign?')) return;
  await fetchJson(`/api/admin/campaigns/${campaignId.value}`, { method: 'DELETE' });
  await refreshCampaigns();
});

const runMediaAutofillForCampaign = async (overwrite) => {
  if (!campaignId.value) {
    alert('Select or save a campaign first.');
    return;
  }
  autoFillMediaBtn.disabled = true;
  forceRefreshMediaBtn.disabled = true;
  autoFillAllMediaBtn.disabled = true;
  mediaAutofillStatus.textContent = overwrite ? 'Force refreshing media...' : 'Auto-filling media...';
  try {
    const result = await fetchJson(`/api/admin/campaigns/${campaignId.value}/autofill-media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overwrite })
    });
    await refreshCampaigns();
    mediaAutofillStatus.textContent = `Completed. Scanned ${result.scanned_sources} source URLs for selected campaign.`;
  } catch (err) {
    mediaAutofillStatus.textContent = `Media autofill failed: ${err.message}`;
  } finally {
    autoFillMediaBtn.disabled = false;
    forceRefreshMediaBtn.disabled = false;
    autoFillAllMediaBtn.disabled = false;
    autoFillMediaBtn.textContent = 'Auto-fill Media';
  }
};

autoFillMediaBtn.addEventListener('click', async () => {
  await runMediaAutofillForCampaign(false);
});

forceRefreshMediaBtn.addEventListener('click', async () => {
  await runMediaAutofillForCampaign(true);
});

autoFillAllMediaBtn.addEventListener('click', async () => {
  autoFillMediaBtn.disabled = true;
  forceRefreshMediaBtn.disabled = true;
  autoFillAllMediaBtn.disabled = true;
  mediaAutofillStatus.textContent = 'Auto-filling media for all campaigns...';
  try {
    const result = await fetchJson('/api/admin/campaigns/autofill-media-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overwrite: false })
    });
    await refreshCampaigns();
    mediaAutofillStatus.textContent = `Completed all campaigns. Updated ${result.updated_campaigns}/${result.total_campaigns}, failed ${result.failed_campaigns}, scanned ${result.scanned_sources} source URLs.`;
  } catch (err) {
    mediaAutofillStatus.textContent = `Bulk media autofill failed: ${err.message}`;
  } finally {
    autoFillMediaBtn.disabled = false;
    forceRefreshMediaBtn.disabled = false;
    autoFillAllMediaBtn.disabled = false;
  }
});

campaignForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    id: campaignId.value || undefined,
    name: campaignName.value.trim(),
    brand: campaignBrand.value.trim(),
    agency: campaignAgency.value.trim(),
    year: Number(campaignYear.value),
    summary: campaignSummary.value.trim(),
    thumbnail_url: campaignThumbnailUrl.value.trim() || null,
    brand_logo_url: campaignBrandLogoUrl.value.trim() || null,
    case_film_url: campaignCaseFilmUrl.value.trim() || null,
    deep_dive_url: campaignDeepDiveUrl.value.trim() || null,
    deep_dive_label: campaignDeepDiveLabel.value.trim() || null,
    awards: campaignAwards.value.split(',').map(a => a.trim()).filter(Boolean),
    verification_status: campaignVerification.value,
    pattern_ids: Array.from(campaignPatterns.selectedOptions).map(opt => opt.value),
    scores: {
      novelty: Number(scoreNovelty.value),
      audio_centrality: Number(scoreAudio.value),
      execution: Number(scoreExecution.value),
      cultural_impact: Number(scoreImpact.value),
      transferability: Number(scoreTransfer.value)
    }
  };

  if (campaignId.value) {
    await fetchJson(`/api/admin/campaigns/${campaignId.value}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } else {
    const res = await fetchJson('/api/admin/campaigns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    campaignId.value = res.id;
  }

  await refreshCampaigns();
});

sourceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!campaignId.value) {
    alert('Select or save a campaign first.');
    return;
  }
  await fetchJson('/api/admin/sources', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      campaign_id: campaignId.value,
      title: sourceTitle.value.trim(),
      publisher: sourcePublisher.value.trim(),
      url: sourceUrl.value.trim() || null,
      type: sourceType.value
    })
  });

  sourceTitle.value = '';
  sourcePublisher.value = '';
  sourceUrl.value = '';
  sourceType.value = 'primary';
  await refreshCampaigns();
});

patternForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await fetchJson('/api/admin/patterns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: patternName.value.trim(),
      definition: patternDefinition.value.trim(),
      ingredients: patternIngredients.value.split(',').map(v => v.trim()).filter(Boolean),
      examples: patternExamples.value.split(',').map(v => v.trim()).filter(Boolean),
      risks: patternRisks.value.split(',').map(v => v.trim()).filter(Boolean)
    })
  });
  patternName.value = '';
  patternDefinition.value = '';
  patternIngredients.value = '';
  patternExamples.value = '';
  patternRisks.value = '';
  patterns = await fetchJson('/api/patterns');
  renderPatternOptions();
});

reEnrichBtn.addEventListener('click', async () => {
  const threshold = Number(scrapeThreshold.value || 24);
  reEnrichBtn.disabled = true;
  scrapeSummary.textContent = 'Re-scoring existing queue items...';
  try {
    const response = await fetchJson('/api/admin/scrape/re-enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threshold, apply_disposition: true })
    });
    const result = response.result || {};
    scrapeSummary.innerHTML = `
      <div>Re-scored ${result.refreshed ?? 0} queue items.</div>
      <div>${result.dismissed ?? 0} were dismissed as weak signals and ${result.retained ?? 0} stayed in the queue.</div>
    `;
    await refreshCandidates();
  } catch (err) {
    scrapeSummary.textContent = `Re-enrichment failed: ${err.message}`;
  } finally {
    reEnrichBtn.disabled = false;
  }
});

runScrapeBtn.addEventListener('click', async () => {
  const threshold = Number(scrapeThreshold.value || 24);
  runScrapeBtn.disabled = true;
  scrapeSummary.textContent = 'Running scrape...';
  try {
    const result = await fetchJson('/api/admin/scrape/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threshold })
    });
    renderScrapeDiagnostics(result);
    await refreshCandidates();
  } catch (err) {
    scrapeSummary.textContent = `Scrape failed: ${err.message}`;
  } finally {
    runScrapeBtn.disabled = false;
  }
});

loadData().catch((err) => {
  console.error(err);
  alert('Failed to load admin data.');
});
