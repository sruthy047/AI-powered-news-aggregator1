import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.resolve(ROOT_DIR, 'config.json');
const OUTPUT_PATH = path.resolve(ROOT_DIR, 'data', 'articles.json');

const REQUEST_TIMEOUT_MS = 15000;
const MAX_ALLOWED_ARTICLES = 10;
const MAX_DESCRIPTION_LENGTH = 220;

const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
};

function decodeEntities(text) {
  return String(text || '').replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    (match, entity) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith('#')) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      const lower = entity.toLowerCase();
      return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, lower)
        ? HTML_ENTITIES[lower]
        : match;
    }
  );
}

function unwrapCdata(value) {
  return String(value || '')
    .trim()
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
    .trim();
}

function cleanPlainText(raw) {
  const withoutCdata = unwrapCdata(raw);
  const decodedOnce = decodeEntities(withoutCdata);
  const withoutTags = decodedOnce.replace(/<[^>]*>/g, ' ');
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function truncateText(text, maxLength) {
  if (!text || text.length <= maxLength) {
    return text;
  }
  const sliced = text.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(' ');
  const safeSlice = lastSpace > maxLength * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return safeSlice.replace(/[.,;:\-–—]+$/, '').trim() + '…';
}

function isBlockedHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

function validateHttpUrl(rawUrl, options = { allowPrivate: true }) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!options.allowPrivate && isBlockedHostname(parsed.hostname)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function getTagContent(block, tagName) {
  const pattern = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    'i'
  );
  const match = block.match(pattern);
  return match ? match[1] : '';
}

function getAttribute(tag, attrName) {
  const pattern = new RegExp(
    `${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i'
  );
  const match = tag.match(pattern);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function extractAtomLink(entryBlock) {
  const linkTags = entryBlock.match(/<link\b[^>]*\/?>/gi) || [];
  let fallbackHref = '';
  for (const tag of linkTags) {
    const rel = getAttribute(tag, 'rel').toLowerCase();
    const href = getAttribute(tag, 'href');
    if (href && (!rel || rel === 'alternate')) {
      return href;
    }
    if (href && !fallbackHref) {
      fallbackHref = href;
    }
  }
  return fallbackHref;
}

function extractImageInfo(block, rawDescription) {
  const mediaMatch = block.match(
    /<media:(?:content|thumbnail)\b[^>]*\burl\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/i
  );
  if (mediaMatch) {
    const url = validateHttpUrl(decodeEntities(mediaMatch[1] ?? mediaMatch[2]));
    if (url) return { url, alt: '' };
  }

  const enclosureTags = block.match(/<enclosure\b[^>]*>/gi) || [];
  for (const tag of enclosureTags) {
    const type = getAttribute(tag, 'type').toLowerCase();
    const url = validateHttpUrl(getAttribute(tag, 'url'));
    if (url && type.startsWith('image/')) {
      return { url, alt: '' };
    }
  }

  const decodedDesc = decodeEntities(unwrapCdata(rawDescription));
  const imgMatch = decodedDesc.match(/<img\b[^>]*>/i);
  if (imgMatch) {
    const url = validateHttpUrl(getAttribute(imgMatch[0], 'src'));
    const alt = cleanPlainText(getAttribute(imgMatch[0], 'alt'));
    if (url) return { url, alt };
  }

  return { url: '', alt: '' };
}

function formatPublicationDate(rawDate) {
  const cleaned = cleanPlainText(rawDate);
  if (!cleaned) {
    return { dateLabel: 'Date unavailable', dateTime: '' };
  }
  const parsed = new Date(cleaned);
  if (Number.isNaN(parsed.getTime())) {
    return { dateLabel: cleaned, dateTime: '' };
  }
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
  const dateTime = parsed.toISOString().slice(0, 10);
  return { dateLabel, dateTime };
}

function createSlug(text, index) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug ? `${slug}-${index + 1}` : `article-${index + 1}`;
}

function deriveSourceName(feedXml, feedUrl, fallbackName) {
  const channelTitle = cleanPlainText(getTagContent(feedXml, 'title'));
  if (fallbackName && fallbackName.trim()) {
    return fallbackName.trim();
  }
  if (channelTitle) {
    const parts = channelTitle.split(/\s*(?:--|\||—|–)\s*/).filter(Boolean);
    return parts.length > 1 ? parts[parts.length - 1] : parts[0];
  }
  try {
    return new URL(feedUrl).hostname.replace(/^www\./i, '');
  } catch {
    return 'Science Feed';
  }
}

/**
 * Parses up to `limit` items from an RSS 2.0 or Atom XML feed.
 * Deliberately performs no duplicate detection or article memory.
 */
function parseFeedArticles(xml, limit, defaults) {
  const rssItems = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || [];
  const atomEntries = xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) || [];
  const isAtom = rssItems.length === 0 && atomEntries.length > 0;
  const rawEntries = isAtom ? atomEntries : rssItems;

  const articles = [];

  for (let i = 0; i < rawEntries.length && articles.length < limit; i++) {
    const entry = rawEntries[i];
    const headline = cleanPlainText(getTagContent(entry, 'title'));
    const rawLink = isAtom
      ? extractAtomLink(entry)
      : cleanPlainText(getTagContent(entry, 'link'));
    const externalUrl = validateHttpUrl(rawLink);

    if (!headline || !externalUrl) {
      continue;
    }

    const rawDescription = isAtom
      ? getTagContent(entry, 'summary') || getTagContent(entry, 'content')
      : getTagContent(entry, 'description') || getTagContent(entry, 'content:encoded');
    const description = truncateText(
      cleanPlainText(rawDescription) || 'Open the original article to read the full story.',
      MAX_DESCRIPTION_LENGTH
    );

    const rawDate = isAtom
      ? getTagContent(entry, 'published') || getTagContent(entry, 'updated')
      : getTagContent(entry, 'pubDate') || getTagContent(entry, 'dc:date');
    const { dateLabel, dateTime } = formatPublicationDate(rawDate);

    const rawCategory = cleanPlainText(getTagContent(entry, 'category'));
    const category = (rawCategory || defaults.category || 'SCIENCE NEWS').toUpperCase();

    const imageInfo = extractImageInfo(entry, rawDescription);

    articles.push({
      id: createSlug(headline, articles.length),
      category,
      headline,
      description,
      dateLabel,
      dateTime,
      image: imageInfo.url,
      imageAlt: imageInfo.alt || headline,
      externalUrl,
      sourceName: defaults.sourceName,
    });
  }

  return {
    totalFoundInFeed: rawEntries.length,
    articles,
    format: isAtom ? 'Atom' : 'RSS 2.0',
  };
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Configuration file not found at ${CONFIG_PATH}`);
  }
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function resolveNewsBotEnabled(config) {
  const envOverride = process.env.NEWS_BOT_ENABLED;
  if (typeof envOverride === 'string' && envOverride.trim() !== '') {
    return envOverride.trim().toLowerCase() === 'true';
  }
  return config.newsBotEnabled === true;
}

async function fetchRssXml(feedUrl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(feedUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'NOVA-SCIENCE-NewsBot/1.0 (+https://github.com)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      },
    });

    if (!validateHttpUrl(response.url || feedUrl, { allowPrivate: false })) {
      throw new Error('Feed redirected to an unsupported or restricted URL.');
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function writeArticles(articles) {
  const dataDir = path.dirname(OUTPUT_PATH);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(articles, null, 2)}\n`, 'utf8');
}

async function main() {
  console.log('--- NOVA SCIENCE News Bot ---');

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`[ERROR] Could not read config.json: ${error.message}`);
    console.log('Existing data/articles.json was left unchanged.');
    return;
  }

  const botEnabled = resolveNewsBotEnabled(config);
  if (!botEnabled) {
    console.log('News bot is disabled (newsBotEnabled: false). Skipping RSS fetch.');
    console.log('Retrieved 0 articles (bot disabled). Existing data/articles.json was left unchanged.');
    return;
  }

  const feedUrl = validateHttpUrl(config.rssFeedUrl, { allowPrivate: false });
  if (!feedUrl) {
    console.error(
      `[ERROR] Invalid RSS feed URL in config.json: "${config.rssFeedUrl ?? ''}". Please provide a valid public http:// or https:// URL.`
    );
    console.log('Retrieved 0 articles. Existing data/articles.json was left unchanged.');
    return;
  }

  const requestedLimit = Number(config.maxArticles);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.floor(requestedLimit), 1), MAX_ALLOWED_ARTICLES)
    : MAX_ALLOWED_ARTICLES;

  console.log(`Status: Enabled`);
  console.log(`Feed URL: ${feedUrl}`);
  console.log(`Article limit: up to ${limit} (duplicate detection disabled)`);

  let xml;
  try {
    xml = await fetchRssXml(feedUrl);
  } catch (error) {
    const reason =
      error && error.name === 'AbortError'
        ? `Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`
        : error.message;
    console.error(`[ERROR] Failed to fetch RSS feed: ${reason}`);
    console.log('Retrieved 0 articles. Existing data/articles.json was left unchanged.');
    return;
  }

  if (!xml || (!/<item[\s>]/i.test(xml) && !/<entry[\s>]/i.test(xml))) {
    console.error(
      '[ERROR] The URL did not return a valid RSS or Atom feed with articles.'
    );
    console.log('Retrieved 0 articles. Existing data/articles.json was left unchanged.');
    return;
  }

  const sourceName = deriveSourceName(xml, feedUrl, config.defaultSourceName);
  const { totalFoundInFeed, articles, format } = parseFeedArticles(xml, limit, {
    category: config.defaultCategory,
    sourceName,
  });

  if (articles.length === 0) {
    console.error(
      `[ERROR] Parsed ${totalFoundInFeed} ${format} entries, but none contained a valid title and link.`
    );
    console.log('Retrieved 0 articles. Existing data/articles.json was left unchanged.');
    return;
  }

  writeArticles(articles);

  console.log(`Feed format: ${format}`);
  console.log(`Entries found in feed: ${totalFoundInFeed}`);
  console.log(`Retrieved ${articles.length} articles and saved them to data/articles.json.`);
  articles.forEach((article, idx) => {
    console.log(`  ${idx + 1}. [${article.dateLabel}] ${article.headline}`);
  });
}

main();
