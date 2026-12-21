import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.resolve(ROOT_DIR, 'config.json');
const OUTPUT_PATH = path.resolve(ROOT_DIR, 'data', 'articles.json');

const REQUEST_TIMEOUT_MS = 15000;
const MAX_ALLOWED_ARTICLES = 10;
const MAX_DESCRIPTION_LENGTH = 220;
const MAX_SOURCE_TEXT_LENGTH = 2500;
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_SUMMARY_PROMPT =
  'Summarise this news article in 2 short sentences for a 13 year old reader. Use only the facts that are in the text below.';
const MAX_API_RETRIES = 2;

const SUMMARY_SYSTEM_INSTRUCTION = [
  'You are a clear, friendly science news editor writing for a 13-year-old reader.',
  'Follow the user prompt exactly and return EXACTLY two short, complete sentences.',
  'Rules:',
  '- Keep the main discovery, technology, or event and key context from the original text.',
  '- Use ONLY facts explicitly stated in the provided headline and article text.',
  '- Do NOT invent, guess, or add any names, dates, numbers, statistics, locations, or events.',
  '- Output ONLY the two plain-text sentences as a single paragraph, with no bullet points, markdown, quotation marks, labels, or extra commentary.',
].join('\n');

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
  const sourceTexts = [];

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
    const fullCleanText = cleanPlainText(rawDescription);
    const description = truncateText(
      fullCleanText || 'Open the original article to read the full story.',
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
      summary: '',
      dateLabel,
      dateTime,
      image: imageInfo.url,
      imageAlt: imageInfo.alt || headline,
      externalUrl,
      sourceName: defaults.sourceName,
    });
    sourceTexts.push(fullCleanText.slice(0, MAX_SOURCE_TEXT_LENGTH));
  }

  return {
    totalFoundInFeed: rawEntries.length,
    articles,
    sourceTexts,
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

function normalizeSummaryText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
}

function countSentences(text) {
  if (!text) return 0;
  // Temporarily mask common abbreviations and decimal dots so they don't inflate counts.
  const masked = text
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi, '$1<DOT>')
    .replace(/(\d)\.(\d)/g, '$1<DOT>$2')
    .replace(/\b([A-Z])\./g, '$1<DOT>');

  const matches = masked.match(/[^.!?]+[.!?]+(?=\s|$)/g);
  return matches ? matches.filter((s) => s.replace(/<DOT>/g, '.').trim().length > 0).length : 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorStatus(error) {
  const direct = error && (error.status ?? error.statusCode ?? error.httpMeta?.response?.status);
  if (typeof direct === 'number') return direct;
  const match = String(error?.message || '').match(/\b(4\d{2}|5\d{2})\b/);
  return match ? Number(match[1]) : undefined;
}

function getErrorBody(error) {
  const body = error && (error.body ?? error.error?.message ?? '');
  return typeof body === 'string' ? body : JSON.stringify(body || '');
}

function isAuthError(error) {
  const status = getErrorStatus(error);
  const combined = `${error?.message || ''} ${getErrorBody(error)}`;
  return (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED/i.test(combined)
  );
}

function isRetryableError(error) {
  const status = getErrorStatus(error);
  const message = String(error?.message || '');
  if (status === 429 || (typeof status === 'number' && status >= 500)) {
    return true;
  }
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|overloaded|temporarily/i.test(message);
}

function formatSafeErrorMessage(error) {
  const raw = String(error?.message || error || 'Unknown error');
  const status = getErrorStatus(error);
  const cleaned = raw.replace(/:\s*\{"httpMeta"[\s\S]*$/i, '').trim();
  let message = cleaned || (status ? `HTTP ${status} error from Gemini API.` : 'Unknown Gemini API error.');
  if (isAuthError(error) && status) {
    message = `HTTP ${status} — authentication failed or invalid API key.`;
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey.trim()) {
    message = message.split(apiKey.trim()).join('[REDACTED]');
  }
  return message;
}

async function callGeminiSummary(ai, model, summaryPrompt, article, sourceText, extraReminder = '') {
  const promptParts = [
    summaryPrompt,
    '',
    `Headline: ${article.headline}`,
    `Publication Date: ${article.dateLabel}`,
    `Article Text: ${sourceText || article.description}`,
  ];
  if (extraReminder) {
    promptParts.push('', extraReminder);
  }

  const thinkingLevel = model === 'gemini-3.5-flash-lite' ? 'minimal' : 'low';

  let lastError;
  for (let attempt = 0; attempt <= MAX_API_RETRIES; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model,
        input: promptParts.join('\n'),
        system_instruction: SUMMARY_SYSTEM_INSTRUCTION,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
      });

      const output = normalizeSummaryText(interaction.output_text);
      if (!output) {
        throw new Error('Gemini returned an empty response.');
      }
      return output;
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error) || attempt === MAX_API_RETRIES) {
        throw error;
      }
      const delayMs = 1500 * Math.pow(2, attempt);
      await sleep(delayMs);
    }
  }
  throw lastError;
}

async function summarizeArticles(articles, sourceTexts, config) {
  const summarizationEnabled = config.geminiSummarizationEnabled !== false;
  if (!summarizationEnabled) {
    console.log('Summarization status: Disabled (geminiSummarizationEnabled: false).');
    return { status: 'disabled', succeeded: 0, failed: 0 };
  }

  const apiKey = typeof process.env.GEMINI_API_KEY === 'string'
    ? process.env.GEMINI_API_KEY.trim()
    : '';
  if (!apiKey) {
    console.warn(
      '[WARN] GEMINI_API_KEY is not set. Skipping Gemini summarization; original RSS descriptions will be used.'
    );
    console.log('Summarization status: Skipped (0/' + articles.length + ' summarized).');
    return { status: 'skipped_missing_key', succeeded: 0, failed: 0 };
  }

  const model =
    typeof config.geminiModel === 'string' && config.geminiModel.trim()
      ? config.geminiModel.trim()
      : DEFAULT_GEMINI_MODEL;

  const summaryPrompt =
    typeof config.summaryPrompt === 'string' && config.summaryPrompt.trim()
      ? config.summaryPrompt.trim()
      : DEFAULT_SUMMARY_PROMPT;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  console.log(`Generating 2-sentence summaries using Gemini (${model})...`);

  let succeeded = 0;
  let failed = 0;
  let abortAll = false;

  for (let i = 0; i < articles.length; i++) {
    const article = articles[i];
    if (abortAll) {
      failed += 1;
      console.warn(`  [${i + 1}/${articles.length}] Skipped (API key error): ${article.headline}`);
      continue;
    }

    try {
      let summary = await callGeminiSummary(ai, model, summaryPrompt, article, sourceTexts[i]);
      let sentenceCount = countSentences(summary);

      if (sentenceCount !== 2) {
        summary = await callGeminiSummary(
          ai,
          model,
          summaryPrompt,
          article,
          sourceTexts[i],
          `Your previous draft had ${sentenceCount} sentence(s). Rewrite it so it contains EXACTLY 2 short, complete sentences.`
        );
        sentenceCount = countSentences(summary);
      }

      if (sentenceCount !== 2) {
        throw new Error(`Summary returned ${sentenceCount} sentence(s) instead of exactly 2.`);
      }

      article.summary = summary;
      succeeded += 1;
      console.log(`  [${i + 1}/${articles.length}] Summarized (2 sentences): ${article.headline}`);
    } catch (error) {
      failed += 1;
      const safeMessage = formatSafeErrorMessage(error);
      console.error(`  [${i + 1}/${articles.length}] Failed: ${article.headline} — ${safeMessage}`);

      if (isAuthError(error)) {
        console.error(
          '[ERROR] Gemini API authentication failed. Please check GEMINI_API_KEY in Settings > Secrets or GitHub Repository Secrets.'
        );
        abortAll = true;
      }
    }
  }

  const label =
    succeeded === articles.length
      ? 'Success'
      : succeeded > 0
        ? 'Partial success'
        : 'Failed';
  console.log(`Summarization status: ${label} (${succeeded}/${articles.length} summarized, ${failed} failed).`);

  return { status: label.toLowerCase(), succeeded, failed };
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

  console.log('Status: Enabled');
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
  const { totalFoundInFeed, articles, sourceTexts, format } = parseFeedArticles(xml, limit, {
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

  console.log(`Feed format: ${format}`);
  console.log(`Entries found in feed: ${totalFoundInFeed}`);
  console.log(`Retrieved ${articles.length} articles from RSS feed.`);

  await summarizeArticles(articles, sourceTexts, config);

  writeArticles(articles);
  console.log(`Saved ${articles.length} articles to data/articles.json.`);
}

main();
