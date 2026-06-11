import { cleanText, normalizeUrl } from './base.js';

const parseItems = (xml, baseUrl, itemTag) => {
  const items = [];
  const itemRe = new RegExp(`<${itemTag}>([\\s\\S]*?)<\\/${itemTag}>`, 'gi');
  let itemMatch;
  while ((itemMatch = itemRe.exec(xml)) !== null) {
    const node = itemMatch[1];
    const title = cleanText((node.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const link = cleanText((node.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || '');
    const atomLink = (node.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>(?:<\/link>)?/i) || [])[1] || '';
    const desc = cleanText(
      (node.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1]
      || (node.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1]
      || (node.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1]
      || ''
    );
    const url = normalizeUrl(baseUrl, link || atomLink);
    if (!url || !title) continue;
    items.push({ title, url, description: desc });
  }
  return items;
};

export const scrapeRssSource = ({ body, source }) => {
  const rssItems = parseItems(body, source.url, 'item');
  const atomItems = parseItems(body, source.url, 'entry');
  return [...rssItems, ...atomItems];
};
