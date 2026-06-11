import { cleanText, normalizeUrl } from './base.js';

const extractHtmlLinks = (html, baseUrl) => {
  const links = [];
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    const href = match[1];
    const text = cleanText(match[2]);
    const url = normalizeUrl(baseUrl, href);
    if (!url || !text) continue;
    links.push({ url, title: text, description: '' });
  }
  return links;
};

export const scrapeHtmlSource = ({ body, source }) => extractHtmlLinks(body, source.url);
