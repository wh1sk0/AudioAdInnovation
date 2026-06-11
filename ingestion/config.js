import fs from 'fs';
import path from 'path';

export const AUDIO_KEYWORDS = [
  'audio', 'radio', 'podcast', 'sonic', 'voice', 'sound', 'music',
  'binaural', 'asmr', 'spotify', 'whatsapp', 'ear', 'hearing'
];

export const INNOVATION_KEYWORDS = [
  'innovative', 'innovation', 'first', 'new', 'breakthrough', 'creative',
  'immersive', 'interactive', 'ai', 'ar', 'inclusive', 'accessibility'
];

export const CAMPAIGN_CONTEXT_KEYWORDS = [
  'campaign', 'brand', 'ad', 'ads', 'advertising', 'creative', 'spot',
  'activation', 'launch', 'commercial', 'marketing', 'case study'
];

export const BUZZ_KEYWORDS = [
  'grand prix', 'gold', 'silver', 'winner', 'award', 'viral', 'buzz',
  'shortlist', 'lion', 'clio', 'd&ad', 'one show'
];

export const DEFAULT_DISCOVERY_THRESHOLD = 24;
export const DEFAULT_AUTO_APPROVE_THRESHOLD = 42;

export const PATTERN_KEYWORDS = {
  'participatory-hotline': ['hotline', 'call', 'voicemail', 'phone', 'dial'],
  'audio-hijack': ['hijack', 'interrupt', 'takeover', 'pirate'],
  'hidden-message-audio': ['hidden', 'spectrogram', 'decode', 'steganography'],
  'alternate-audio-editions': ['commentary', 're-record', 'dub', 'alt track'],
  'voice-notes-whatsapp': ['whatsapp', 'voice note', 'messaging'],
  'dynamic-contextual-audio': ['contextual', 'dynamic', 'programmatic', 'trigger'],
  'voice-activated-experiences': ['alexa', 'assistant', 'voice-activated'],
  'sonic-branding-as-content': ['sonic logo', 'jingle', 'soundmark', 'brand sound'],
  'asmr-sensory': ['asmr', 'binaural', '3d audio', 'immersive sound'],
  'ugc-audio': ['user-generated', 'ugc', 'community', 'submit'],
  'empathy-accessibility': ['blind', 'accessibility', 'inclusion', 'therapy', 'health'],
  'music-collabs': ['artist', 'collaboration', 'track', 'album'],
  'comedy-satire': ['satire', 'comedy', 'humor', 'parody'],
  'data-driven-personalization': ['personalized', 'data-driven', 'tailored'],
  'audio-physical-proxy': ['feel', 'sensation', 'simulate', 'experience']
};

export const loadScrapeSources = () => {
  const configPath = path.join(process.cwd(), 'data', 'scrape_sources.json');
  return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
};
