const REDDIT_DEFAULT_USER_AGENT = 'AudioInnovationAgent/1.0 (+internal research crawler)';

export const scrapeRedditSource = ({ body, source }) => {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }

  const children = payload?.data?.children || [];
  const minScore = Number.isFinite(source.min_score) ? source.min_score : 75;

  return children
    .map((entry) => entry?.data)
    .filter(Boolean)
    .filter((post) => (post.score || 0) >= minScore)
    .map((post) => {
      const permalink = post.permalink ? `https://www.reddit.com${post.permalink}` : source.url;
      const title = post.title || '';
      const bodyText = [post.selftext || '', post.link_flair_text || '', post.subreddit_name_prefixed || '']
        .filter(Boolean)
        .join(' ')
        .trim();
      return {
        title,
        url: permalink,
        description: bodyText,
        discovered_at: post.created_utc || null
      };
    })
    .filter((item) => item.title);
};

export const buildRedditRequestInit = () => ({
  headers: {
    'User-Agent': REDDIT_DEFAULT_USER_AGENT,
    Accept: 'application/json'
  }
});
