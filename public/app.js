const patternGrid = document.getElementById('patternGrid');
const campaignGrid = document.getElementById('campaignGrid');
const searchInput = document.getElementById('searchInput');
const patternFilter = document.getElementById('patternFilter');
const brandFilter = document.getElementById('brandFilter');
const agencyFilter = document.getElementById('agencyFilter');
const yearFilter = document.getElementById('yearFilter');
const verificationFilter = document.getElementById('verificationFilter');
const clearFilters = document.getElementById('clearFilters');
const campaignModal = document.getElementById('campaignModal');
const campaignModalBackdrop = document.getElementById('campaignModalBackdrop');
const campaignModalClose = document.getElementById('campaignModalClose');
const campaignModalBody = document.getElementById('campaignModalBody');
const resultCount = document.getElementById('resultCount');

const patternCountEl = document.getElementById('patternCount');
const campaignCountEl = document.getElementById('campaignCount');
const verifiedCountEl = document.getElementById('verifiedCount');

const analystQuestionBar = document.getElementById('analystQuestionBar');
const analystEntityFilter = document.getElementById('analystEntityFilter');
const analystWindowFilter = document.getElementById('analystWindowFilter');
const analystVerificationFilter = document.getElementById('analystVerificationFilter');
const analystPatternFilter = document.getElementById('analystPatternFilter');
const analystSummary = document.getElementById('analystSummary');
const analystSecondarySummary = document.getElementById('analystSecondarySummary');
const analystResults = document.getElementById('analystResults');
const copyAnalystBrief = document.getElementById('copyAnalystBrief');
const systemStatusContent = document.getElementById('systemStatusContent');

const state = {
  patterns: [],
  campaigns: [],
  analystQuestion: 'innovative-agencies',
  analystAnswer: null
};

const ANALYST_PRESETS = {
  'innovative-agencies': { entity: 'agency', label: 'Most innovative agencies in audio today' },
  'novel-brands': { entity: 'brand', label: 'Most novel brands in audio' },
  'participatory-leaders': { entity: 'agency', label: 'Who is strongest in participatory audio' },
  'accessibility-leaders': { entity: 'agency', label: 'Who is strongest in accessibility-led audio' },
  'consistent-vs-experimental': { entity: 'agency', label: 'Who is most consistent versus most experimental' }
};

const SCORE_DIMENSIONS = [
  { key: 'novelty', label: 'Novelty', desc: 'How original is the core idea? Does it introduce a new creative mechanic or reframe an existing one in a way the industry has not seen?' },
  { key: 'audio_centrality', label: 'Audio Centrality', desc: 'Is audio the primary creative mechanism, not just a channel?' },
  { key: 'execution', label: 'Execution', desc: 'How well was the idea brought to life from a craft and delivery standpoint?' },
  { key: 'cultural_impact', label: 'Cultural Impact', desc: 'Did the campaign create conversation, press, or measurable resonance?' },
  { key: 'transferability', label: 'Transferability', desc: 'How adaptable is the core mechanic to other brands or categories?' }
];

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => {
      item.classList.remove('active');
      item.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.remove('active'));
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
  });
});

const toEmbedUrl = (url) => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/embed/')) return parsed.toString();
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

const avgScore = (scores) => {
  if (!scores) return 0;
  const values = [
    scores.novelty,
    scores.audio_centrality,
    scores.execution,
    scores.cultural_impact,
    scores.transferability
  ].map(Number).filter((value) => !Number.isNaN(value));
  if (!values.length) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
};

const scoreRing = (value, max = 10) => {
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.min(value / max, 1);
  const offset = circumference * (1 - pct);
  return `
    <div class="score-ring">
      <svg viewBox="0 0 36 36">
        <circle class="score-ring-bg" cx="18" cy="18" r="${radius}" />
        <circle class="score-ring-fill" cx="18" cy="18" r="${radius}"
          stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" />
      </svg>
      <span class="score-ring-value">${value}</span>
    </div>`;
};

const qs = (params) => {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) query.set(key, value);
  });
  const queryString = query.toString();
  return queryString ? `?${queryString}` : '';
};

const fetchJson = async (url, options) => {
  const res = await fetch(url, options);
  if (!res.ok) {
    const message = await res.text();
    throw new Error(message || 'Request failed');
  }
  return res.json();
};

const fetchPatterns = async () => {
  state.patterns = await fetchJson('/api/patterns');
  patternCountEl.textContent = state.patterns.length;
  renderPatterns();
};

const renderSystemStatus = (status) => {
  const lastRefresh = status?.last_refresh;
  if (!status) {
    systemStatusContent.textContent = 'Status unavailable.';
    return;
  }

  const completedAt = lastRefresh?.completed_at
    ? new Date(lastRefresh.completed_at).toLocaleString()
    : 'No refresh run recorded yet';
  const summary = lastRefresh?.summary || {};

  systemStatusContent.innerHTML = `
    <div class="system-status-grid">
      <div><strong>${status.counts.campaigns}</strong><span>Campaigns</span></div>
      <div><strong>${status.counts.verified_campaigns}</strong><span>Verified</span></div>
      <div><strong>${status.counts.pending_candidates}</strong><span>Pending review</span></div>
      <div><strong>${lastRefresh?.status || 'idle'}</strong><span>Last run status</span></div>
    </div>
    <p class="system-status-copy">The radar collects candidates on a schedule, keeps them in review when needed, and updates the analyst view from the live library.</p>
    <p class="system-status-meta">Last refresh: ${completedAt}</p>
    <p class="system-status-meta">${summary.inserted_candidates || 0} candidates added from ${summary.audio_relevant_items || 0} audio-relevant items across ${summary.fetched_sources || 0}/${summary.attempted_sources || 0} reachable sources.</p>
    <p class="system-status-meta">${summary.skipped_non_novel || 0} were rejected as weak audio-innovation signals before they hit the queue.</p>
  `;
};

const fetchFilters = async () => {
  const data = await fetchJson('/api/filters');
  const fill = (items, selectEl) => {
    items.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = typeof item === 'object' ? item.id : item;
      opt.textContent = typeof item === 'object' ? item.name : item;
      selectEl.appendChild(opt);
    });
  };

  fill(data.patterns, patternFilter);
  fill(data.patterns, analystPatternFilter);
  fill(data.brands, brandFilter);
  fill(data.agencies, agencyFilter);
  fill(data.years, yearFilter);
};

const fetchSystemStatus = async () => {
  const status = await fetchJson('/api/status');
  renderSystemStatus(status);
};

const fetchCampaigns = async () => {
  const params = {
    search: searchInput.value.trim(),
    pattern: patternFilter.value,
    brand: brandFilter.value,
    agency: agencyFilter.value,
    year: yearFilter.value,
    verification: verificationFilter.value
  };
  state.campaigns = await fetchJson(`/api/campaigns${qs(params)}`);
  campaignCountEl.textContent = state.campaigns.length;
  verifiedCountEl.textContent = state.campaigns.filter((campaign) => campaign.verification_status === 'verified').length;
  resultCount.textContent = state.campaigns.length;
  renderCampaigns();
};

const renderCampaigns = () => {
  campaignGrid.innerHTML = '';
  if (!state.campaigns.length) {
    campaignGrid.innerHTML = '<div class="campaign-no-results">No campaigns match the current filters.</div>';
    return;
  }

  state.campaigns.forEach((campaign, index) => {
    const card = document.createElement('div');
    card.className = 'campaign-card';
    card.style.animationDelay = `${Math.min(index * 0.04, 0.6)}s`;

    const patternTags = (campaign.patterns || []).map((pattern) => `<span class="tag">${pattern.name}</span>`).join('');
    const average = avgScore(campaign.scores);
    const media = campaign.thumbnail_url
      ? `<img class="campaign-thumb" src="${campaign.thumbnail_url}" alt="${campaign.name}" loading="lazy" />`
      : '<div class="campaign-thumb campaign-thumb-placeholder">No image</div>';
    const logo = campaign.brand_logo_url
      ? `<img class="brand-logo-badge" src="${campaign.brand_logo_url}" alt="${campaign.brand}" loading="lazy" />`
      : '';
    const verified = campaign.verification_status === 'verified'
      ? '<span class="verified-badge">Verified</span>'
      : '';

    card.innerHTML = `
      <div class="campaign-media-wrap">${media}${logo}</div>
      <div class="campaign-body">
        <h3>${campaign.name}</h3>
        <div class="meta">
          <span>${campaign.brand}</span>
          <span>${campaign.agency}</span>
          <span>${campaign.year}</span>
          ${verified}
        </div>
        <div class="tag-list">${patternTags}</div>
        <div class="campaign-score-bar" title="Average of the five innovation dimensions">
          ${scoreRing(average)}
          <span class="score-ring-label">Avg score</span>
        </div>
      </div>
    `;

    card.addEventListener('click', () => openCampaignModal(campaign));
    campaignGrid.appendChild(card);
  });
};

const renderCampaignDetail = (campaign) => {
  const scores = campaign.scores || {};
  const embedUrl = toEmbedUrl(campaign.case_film_url);
  const media = embedUrl
    ? `<iframe class="detail-video" src="${embedUrl}" title="${campaign.name}" allowfullscreen loading="lazy"></iframe>`
    : campaign.thumbnail_url
      ? `<img class="detail-image" src="${campaign.thumbnail_url}" alt="${campaign.name}" />`
      : '';

  const deepDive = campaign.deep_dive_url
    ? `<a class="deep-dive-link" href="${campaign.deep_dive_url}" target="_blank" rel="noreferrer">${campaign.deep_dive_label || 'Read Deep Dive'} &rarr;</a>`
    : '';

  const awards = (campaign.awards || []).filter(Boolean);
  const awardsHtml = awards.length
    ? `<div class="detail-section">
        <p class="detail-section-title">Awards</p>
        <div class="detail-awards">${awards.map((award) => `<span class="award-badge">${award}</span>`).join('')}</div>
      </div>`
    : '';

  const sources = campaign.sources || [];
  const sourcesHtml = sources.length
    ? `<div class="detail-section">
        <p class="detail-section-title">Sources</p>
        <div class="detail-sources">${sources.map((source) => {
          const label = `${source.publisher}: ${source.title} (${source.type})`;
          return source.url
            ? `<a class="detail-source-item" href="${source.url}" target="_blank" rel="noreferrer">${label}</a>`
            : `<span class="detail-source-item">${label}</span>`;
        }).join('')}</div>
      </div>`
    : '';

  const patternTags = (campaign.patterns || []).map((pattern) => `<span class="tag">${pattern.name}</span>`).join('');

  campaignModalBody.innerHTML = `
    <div class="detail-header">
      ${campaign.brand_logo_url ? `<img class="brand-logo-detail" src="${campaign.brand_logo_url}" alt="${campaign.brand}" />` : ''}
      <div>
        <h2>${campaign.name}</h2>
        <div class="meta">
          <span>${campaign.brand}</span>
          <span>${campaign.agency}</span>
          <span>${campaign.year}</span>
        </div>
      </div>
    </div>
    ${media}
    <p class="detail-summary">${campaign.summary}</p>
    ${deepDive}
    <div class="detail-scores-section">
      <div class="detail-scores-header">
        <p class="detail-section-title">Innovation Scores</p>
        <button class="score-legend-toggle" type="button">What do these mean?</button>
      </div>
      <div class="score-legend hidden">
        <p class="score-legend-intro">Each campaign is rated 0-10 across five dimensions. The average produces the composite score shown on campaign cards.</p>
        <div class="score-legend-grid">
          ${SCORE_DIMENSIONS.map((item) => `<div class="score-legend-item">
            <span class="score-legend-dim">${item.label}</span>
            <span class="score-legend-desc">${item.desc}</span>
          </div>`).join('')}
        </div>
      </div>
      <div class="detail-scores">
        ${SCORE_DIMENSIONS.map((item) => {
          const value = Number(scores[item.key] ?? 0);
          return `<div class="detail-score" title="${item.desc}">
            <span class="detail-score-value">${value || '&mdash;'}</span>
            <span class="detail-score-label">${item.label}</span>
            <div class="detail-score-meter"><div class="detail-score-meter-fill" style="width:${(value / 10) * 100}%"></div></div>
          </div>`;
        }).join('')}
      </div>
    </div>
    <div class="detail-section">
      <p class="detail-section-title">Patterns</p>
      <div class="tag-list">${patternTags || '<span class="detail-empty-inline">None assigned</span>'}</div>
    </div>
    ${awardsHtml}
    ${sourcesHtml}
  `;

  const legendToggle = campaignModalBody.querySelector('.score-legend-toggle');
  const legend = campaignModalBody.querySelector('.score-legend');
  if (legendToggle && legend) {
    legendToggle.addEventListener('click', () => {
      legend.classList.toggle('hidden');
      legendToggle.textContent = legend.classList.contains('hidden') ? 'What do these mean?' : 'Hide legend';
    });
  }
};

const renderEntityDetail = (entity) => {
  const strongestPatterns = (entity.strongest_patterns || []).map((pattern) => `<span class="tag">${pattern.name} · ${pattern.count}</span>`).join('');
  const evidence = (entity.evidence_snippets || []).map((snippet) => `<li>${snippet}</li>`).join('');
  const campaigns = entity.standout_campaigns || [];
  const sources = [...new Map(campaigns.flatMap((campaign) => (campaign.sources || []).map((source) => [`${source.publisher}|${source.title}`, source]))).values()].slice(0, 8);

  campaignModalBody.innerHTML = `
    <div class="detail-header">
      <div>
        <p class="detail-section-title">Analyst View</p>
        <h2>${entity.display_name}</h2>
        <div class="meta">
          <span>${entity.entity_type === 'brand' ? 'Brand' : 'Agency'}</span>
          <span>Score ${entity.primary_score.toFixed(1)}</span>
          <span>${entity.metrics.campaign_count} campaigns</span>
          <span>${entity.metrics.confidence_label} confidence</span>
        </div>
      </div>
    </div>

    <div class="analyst-detail-overview">
      <div class="analyst-detail-score">
        <span class="analyst-score-kicker">Weighted innovation</span>
        <span class="analyst-score-value">${entity.metrics.weighted_innovation_score.toFixed(1)}</span>
        <span class="analyst-score-caption">0-10 scale before display ranking conversion</span>
      </div>
      <div class="analyst-detail-metrics">
        <div><strong>${entity.metrics.avg_novelty}</strong><span>Avg novelty</span></div>
        <div><strong>${entity.metrics.avg_audio_centrality}</strong><span>Avg audio centrality</span></div>
        <div><strong>${entity.metrics.avg_execution}</strong><span>Avg execution</span></div>
        <div><strong>${entity.metrics.avg_cultural_impact}</strong><span>Avg cultural impact</span></div>
      </div>
    </div>

    <p class="detail-summary">${entity.explanation}</p>

    <div class="detail-section">
      <p class="detail-section-title">Why this entity is here</p>
      <ul class="analyst-evidence-list">${evidence}</ul>
    </div>

    <div class="detail-section">
      <p class="detail-section-title">Strongest patterns</p>
      <div class="tag-list">${strongestPatterns || '<span class="detail-empty-inline">No dominant pattern signal yet</span>'}</div>
    </div>

    <div class="detail-section">
      <p class="detail-section-title">Standout campaigns</p>
      <div class="analyst-campaign-list">
        ${campaigns.map((campaign, index) => `
          <button class="analyst-campaign-item" type="button" data-campaign-index="${index}">
            <span>${campaign.name}</span>
            <span>${campaign.year} · ${campaign.campaign_score.toFixed(1)}</span>
          </button>
        `).join('')}
      </div>
    </div>

    <div class="detail-section">
      <p class="detail-section-title">Source trail</p>
      <div class="detail-sources">${sources.map((source) => (
        source.url
          ? `<a class="detail-source-item" href="${source.url}" target="_blank" rel="noreferrer">${source.publisher}: ${source.title}</a>`
          : `<span class="detail-source-item">${source.publisher}: ${source.title}</span>`
      )).join('')}</div>
    </div>
  `;

  campaignModalBody.querySelectorAll('.analyst-campaign-item').forEach((button) => {
    button.addEventListener('click', () => {
      const campaign = campaigns[Number(button.dataset.campaignIndex)];
      if (!campaign) return;
      renderCampaignDetail(campaign);
    });
  });
};

const openCampaignModal = (campaign) => {
  renderCampaignDetail(campaign);
  campaignModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
};

const openEntityModal = async (entity) => {
  const params = qs({
    verification: analystVerificationFilter.value,
    window: analystWindowFilter.value,
    pattern: analystPatternFilter.value
  });
  const payload = await fetchJson(`/api/analyst/entity/${entity.entity_type}/${entity.slug}${params}`);
  renderEntityDetail(payload.entity);
  campaignModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
};

const closeCampaignModal = () => {
  campaignModal.classList.add('hidden');
  campaignModalBody.innerHTML = '';
  document.body.style.overflow = '';
};

const renderPatterns = () => {
  patternGrid.innerHTML = '';
  state.patterns.forEach((pattern, index) => {
    const card = document.createElement('div');
    card.className = 'pattern-card';
    card.style.animationDelay = `${Math.min(index * 0.04, 0.6)}s`;
    card.innerHTML = `
      <div class="pattern-card-header">
        <div>
          <h3>${pattern.name}</h3>
          <p>${pattern.definition}</p>
        </div>
        <span class="pattern-toggle">&#9662;</span>
      </div>
      <div class="pattern-card-body">
        <div class="pattern-card-body-inner">
          <p class="pattern-section-label">Key Ingredients</p>
          <ul>${pattern.ingredients.map((ingredient) => `<li>${ingredient}</li>`).join('')}</ul>
          <p class="pattern-section-label">Risks</p>
          <ul>${pattern.risks.map((risk) => `<li>${risk}</li>`).join('')}</ul>
        </div>
      </div>
    `;
    card.querySelector('.pattern-card-header').addEventListener('click', () => {
      card.classList.toggle('open');
    });
    patternGrid.appendChild(card);
  });
};

const buildBriefText = (answer) => {
  if (!answer?.primary_results?.length) {
    return 'No analyst result is available for the current filters.';
  }
  const topThree = answer.primary_results.slice(0, 3)
    .map((entity, index) => `${index + 1}. ${entity.display_name} (${entity.primary_score.toFixed(1)})`)
    .join('\n');

  const lines = [
    answer.interpreted_question,
    `Criteria: ${answer.criteria.join('; ')}`,
    '',
    answer.narrative_summary || '',
    '',
    'Top results:',
    topThree
  ];

  if (answer.secondary_results?.length) {
    lines.push('');
    lines.push('Secondary view:');
    lines.push(answer.secondary_results.slice(0, 3).map((entity, index) => `${index + 1}. ${entity.display_name} (${entity.primary_score.toFixed(1)})`).join('\n'));
  }

  return lines.join('\n').trim();
};

const renderAnalystResults = (items, mountEl) => {
  mountEl.innerHTML = '';
  if (!items.length) {
    mountEl.innerHTML = '<div class="campaign-no-results">No entities match the current analyst filters.</div>';
    return;
  }

  items.forEach((entity, index) => {
    const card = document.createElement('button');
    card.className = 'analyst-card';
    card.type = 'button';
    card.style.animationDelay = `${Math.min(index * 0.04, 0.6)}s`;

    const strongestPatterns = (entity.strongest_patterns || []).slice(0, 3)
      .map((pattern) => `<span class="tag">${pattern.name}</span>`)
      .join('');
    const campaigns = (entity.standout_campaigns || []).slice(0, 2)
      .map((campaign) => `<span>${campaign.name}</span>`)
      .join('');

    card.innerHTML = `
      <div class="analyst-rank">${index + 1}</div>
      <div class="analyst-card-body">
        <div class="analyst-card-header">
          <div>
            <h3>${entity.display_name}</h3>
            <p>${entity.explanation}</p>
          </div>
          <div class="analyst-score-pill">${entity.primary_score.toFixed(1)}</div>
        </div>
        <div class="analyst-meta">
          <span>${entity.metrics.campaign_count} campaigns</span>
          <span>${entity.metrics.verified_campaign_count} verified</span>
          <span>${entity.metrics.confidence_label} confidence</span>
          <span>${entity.metrics.last_seen_year}</span>
        </div>
        <div class="tag-list">${strongestPatterns}</div>
        <div class="analyst-campaign-preview">${campaigns}</div>
      </div>
    `;

    card.addEventListener('click', () => {
      openEntityModal(entity).catch((error) => {
        console.error(error);
        alert('Failed to load entity detail.');
      });
    });
    mountEl.appendChild(card);
  });
};

const renderAnalystAnswer = () => {
  const answer = state.analystAnswer;
  analystSummary.innerHTML = '';
  analystSecondarySummary.innerHTML = '';

  if (!answer) {
    analystSummary.innerHTML = '<div class="campaign-no-results">Analyst answer not loaded yet.</div>';
    return;
  }

  analystSummary.innerHTML = `
    <div class="analyst-summary-topline">
      <div>
        <p class="detail-section-title">Question</p>
        <h3>${answer.interpreted_question}</h3>
      </div>
      <div class="analyst-summary-stamp">${answer.entity === 'brand' ? 'Brand view' : 'Agency view'}</div>
    </div>
    <p class="analyst-summary-copy">${answer.narrative_summary || 'No narrative summary available.'}</p>
    <div class="analyst-criteria-list">${answer.criteria.map((criterion) => `<span>${criterion}</span>`).join('')}</div>
    <p class="analyst-confidence">${answer.confidence_notes}</p>
  `;

  renderAnalystResults(answer.primary_results || [], analystResults);

  if (answer.secondary_results?.length) {
    analystSecondarySummary.classList.remove('hidden');
    analystSecondarySummary.innerHTML = `
      <div class="analyst-secondary-head">
        <h3>Experimental view</h3>
        <p>These entities score highest when novelty, variance, pattern diversity, and recency are weighted together.</p>
      </div>
      <div class="analyst-secondary-grid"></div>
    `;
    renderAnalystResults(answer.secondary_results, analystSecondarySummary.querySelector('.analyst-secondary-grid'));
  } else {
    analystSecondarySummary.classList.add('hidden');
  }
};

const fetchAnalystAnswer = async () => {
  const payload = {
    question_type: state.analystQuestion,
    entity: analystEntityFilter.value,
    window: analystWindowFilter.value,
    verification: analystVerificationFilter.value,
    pattern: analystPatternFilter.value || null
  };
  state.analystAnswer = await fetchJson('/api/analyst/answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  renderAnalystAnswer();
};

const bindEvents = () => {
  let debounceTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(fetchCampaigns, 200);
  });

  [patternFilter, brandFilter, agencyFilter, yearFilter, verificationFilter].forEach((element) => {
    element.addEventListener('change', fetchCampaigns);
  });

  clearFilters.addEventListener('click', () => {
    searchInput.value = '';
    patternFilter.value = '';
    brandFilter.value = '';
    agencyFilter.value = '';
    yearFilter.value = '';
    verificationFilter.value = '';
    fetchCampaigns();
  });

  analystQuestionBar.querySelectorAll('.analyst-question').forEach((button) => {
    button.addEventListener('click', () => {
      analystQuestionBar.querySelectorAll('.analyst-question').forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
      state.analystQuestion = button.dataset.question;
      const preset = ANALYST_PRESETS[state.analystQuestion];
      if (preset?.entity) {
        analystEntityFilter.value = preset.entity;
      }
      fetchAnalystAnswer().catch((error) => {
        console.error(error);
        analystSummary.innerHTML = '<div class="campaign-no-results">Failed to load analyst answer.</div>';
      });
    });
  });

  [analystEntityFilter, analystWindowFilter, analystVerificationFilter, analystPatternFilter].forEach((element) => {
    element.addEventListener('change', () => {
      fetchAnalystAnswer().catch((error) => {
        console.error(error);
        analystSummary.innerHTML = '<div class="campaign-no-results">Failed to load analyst answer.</div>';
      });
    });
  });

  copyAnalystBrief.addEventListener('click', async () => {
    const text = buildBriefText(state.analystAnswer);
    try {
      await navigator.clipboard.writeText(text);
      copyAnalystBrief.textContent = 'Copied';
      setTimeout(() => {
        copyAnalystBrief.textContent = 'Copy Brief';
      }, 1200);
    } catch {
      copyAnalystBrief.textContent = 'Copy failed';
      setTimeout(() => {
        copyAnalystBrief.textContent = 'Copy Brief';
      }, 1200);
    }
  });

  campaignModalBackdrop.addEventListener('click', closeCampaignModal);
  campaignModalClose.addEventListener('click', closeCampaignModal);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !campaignModal.classList.contains('hidden')) {
      closeCampaignModal();
    }
  });
};

const init = async () => {
  await fetchSystemStatus();
  await fetchFilters();
  await fetchPatterns();
  await fetchCampaigns();
  await fetchAnalystAnswer();
  bindEvents();
};

init().catch((error) => {
  console.error(error);
  analystSummary.innerHTML = '<div class="campaign-no-results">Failed to initialize the library.</div>';
});
