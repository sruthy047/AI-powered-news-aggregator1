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
const MAX_ALLOWED_ARTICLES_PER_SOURCE = 10;
const MAX_ALLOWED_SOURCES = 8;
const MAX_DESCRIPTION_LENGTH = 220;
const MAX_SOURCE_TEXT_LENGTH = 2500;
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_READING_LEVEL = '13-year-old reader';
const DEFAULT_SUMMARY_PROMPT =
  'Summarise this news article in 2 short sentences for a 13 year old reader. Use only the facts that are in the text below.';
const MAX_API_RETRIES = 2;

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'source',
]);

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

function buildSystemInstruction(readingLevel) {
  return [
    `You are a clear, accurate science news editor adapting stories for a ${readingLevel}.`,
    'Follow the user prompt and return EXACTLY two short, complete sentences.',
    'Rules:',
    '- Make the wording clear and easy to understand for the intended reading level.',
    '- Keep the original meaning, main discovery or event, and important facts.',
    '- Use ONLY facts explicitly stated in the provided headline and article text.',
    '- Do NOT invent, guess, or add any names, dates, numbers, statistics, locations, or events.',
    '- Output ONLY the two plain-text sentences as a single paragraph, with no bullet points, markdown, quotation marks, labels, or extra commentary.',
  ].join('\n');
}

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

export function isBlockedHostname(hostname) {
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

export function validateHttpUrl(rawUrl, options = { allowPrivate: true }) {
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

export function normalizeUrlKey(rawUrl) {
  const valid = validateHttpUrl(rawUrl);
  if (!valid) return '';
  try {
    const parsed = new URL(valid);
    parsed.hash = '';
    const cleanHost = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const keptParams = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (!lowerKey.startsWith('utm_') && !TRACKING_PARAMS.has(lowerKey)) {
        keptParams.push([lowerKey, value]);
      }
    }
    keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const query = keptParams.length
      ? '?' + keptParams.map(([k, v]) => `${k}=${v}`).join('&')
      : '';
    return `${cleanHost}${cleanPath}${query}`;
  } catch {
    return '';
  }
}

export function normalizeHeadlineKey(headline) {
  return String(headline || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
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

function createSlug(text, suffix) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug ? `${slug}-${suffix}` : `article-${suffix}`;
}

function deriveSourceName(feedXml, feedUrl, fallbackName) {
  if (fallbackName && fallbackName.trim()) {
    return fallbackName.trim();
  }
  const channelTitle = cleanPlainText(getTagContent(feedXml, 'title'));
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

function parseFeedArticles(xml, limit, defaults, idOffset) {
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

    articles.push({
      id: createSlug(headline, `${dateTime || 'undated'}-${idOffset + articles.length + 1}`),
      category,
      headline,
      description,
      summary: '',
      dateLabel,
      dateTime,
      image: '',
      imageAlt: '',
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

function loadExistingArticles() {
  if (!fs.existsSync(OUTPUT_PATH)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(OUTPUT_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn(
      `[WARN] Could not parse existing data/articles.json (${error.message}). Starting from an empty article memory.`
    );
    return [];
  }
}

function resolveSources(config) {
  const maxSources = Number.isFinite(Number(config.maxSources))
    ? Math.min(Math.max(Math.floor(Number(config.maxSources)), 1), MAX_ALLOWED_SOURCES)
    : MAX_ALLOWED_SOURCES;

  const configuredSources = Array.isArray(config.sources) ? config.sources : [];
  const active = [];
  const seenSourceUrls = new Set();

  for (const source of configuredSources) {
    if (!source || source.enabled === false) continue;
    const validUrl = validateHttpUrl(source.url, { allowPrivate: false });
    if (!validUrl) {
      console.warn(`[WARN] Skipping invalid source URL in config.json: "${source.url ?? ''}"`);
      continue;
    }
    const urlKey = normalizeUrlKey(validUrl);
    if (seenSourceUrls.has(urlKey)) continue;
    seenSourceUrls.add(urlKey);
    active.push({
      name: typeof source.name === 'string' && source.name.trim() ? source.name.trim() : '',
      url: validUrl,
      category:
        typeof source.category === 'string' && source.category.trim()
          ? source.category.trim()
          : config.defaultCategory || 'SCIENCE NEWS',
    });
    if (active.length >= maxSources) {
      if (configuredSources.filter((s) => s && s.enabled !== false).length > maxSources) {
        console.warn(`[WARN] Active sources capped at maximum limit of ${maxSources}.`);
      }
      break;
    }
  }

  // Fallback to legacy single rssFeedUrl if no active sources array is configured
  if (active.length === 0 && config.rssFeedUrl) {
    const validUrl = validateHttpUrl(config.rssFeedUrl, { allowPrivate: false });
    if (validUrl) {
      active.push({
        name: config.defaultSourceName || '',
        url: validUrl,
        category: config.defaultCategory || 'SCIENCE NEWS',
      });
    }
  }

  return active;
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
  const masked = text
    .replace(
      /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi,
      '$1<DOT>'
    )
    .replace(/(\d)\.(\d)/g, '$1<DOT>$2')
    .replace(/\b([A-Z])\./g, '$1<DOT>');

  const matches = masked.match(/[^.!?]+[.!?]+(?=\s|$)/g);
  return matches
    ? matches.filter((s) => s.replace(/<DOT>/g, '.').trim().length > 0).length
    : 0;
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
  let message =
    cleaned || (status ? `HTTP ${status} error from Gemini API.` : 'Unknown Gemini API error.');
  if (isAuthError(error) && status) {
    message = `HTTP ${status} — authentication failed or invalid API key.`;
  }
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey.trim()) {
    message = message.split(apiKey.trim()).join('[REDACTED]');
  }
  return message;
}

async function callGeminiSummary(
  ai,
  model,
  summaryPrompt,
  systemInstruction,
  article,
  sourceText,
  extraReminder = ''
) {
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
        system_instruction: systemInstruction,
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
  if (articles.length === 0) {
    console.log('Summarization status: Skipped (0 new articles to summarize).');
    return { status: 'no_new_articles', succeeded: 0, failed: 0 };
  }

  const summarizationEnabled = config.geminiSummarizationEnabled !== false;
  if (!summarizationEnabled) {
    console.log('Summarization status: Disabled (geminiSummarizationEnabled: false).');
    return { status: 'disabled', succeeded: 0, failed: 0 };
  }

  const apiKey =
    typeof process.env.GEMINI_API_KEY === 'string' ? process.env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) {
    console.warn(
      '[WARN] GEMINI_API_KEY is not set. Skipping Gemini summarization; original RSS descriptions will be used for new articles.'
    );
    console.log(`Summarization status: Skipped (0/${articles.length} summarized).`);
    return { status: 'skipped_missing_key', succeeded: 0, failed: 0 };
  }

  const model =
    typeof config.geminiModel === 'string' && config.geminiModel.trim()
      ? config.geminiModel.trim()
      : DEFAULT_GEMINI_MODEL;

  const readingLevel =
    typeof config.readingLevel === 'string' && config.readingLevel.trim()
      ? config.readingLevel.trim()
      : DEFAULT_READING_LEVEL;

  const summaryPrompt =
    typeof config.summaryPrompt === 'string' && config.summaryPrompt.trim()
      ? config.summaryPrompt.trim()
      : DEFAULT_SUMMARY_PROMPT;

  const systemInstruction = buildSystemInstruction(readingLevel);

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  console.log(
    `Adapting ${articles.length} new article(s) for ${readingLevel} using Gemini (${model})...`
  );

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
      let summary = await callGeminiSummary(
        ai,
        model,
        summaryPrompt,
        systemInstruction,
        article,
        sourceTexts[i]
      );
      let sentenceCount = countSentences(summary);

      if (sentenceCount !== 2) {
        summary = await callGeminiSummary(
          ai,
          model,
          summaryPrompt,
          systemInstruction,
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
  console.log(
    `Summarization status: ${label} (${succeeded}/${articles.length} summarized, ${failed} failed).`
  );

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
        Accept:
          'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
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

function sortByDateDescending(articles) {
  return [...articles].sort((a, b) => {
    const dateA = a.dateTime || '';
    const dateB = b.dateTime || '';
    if (dateA && dateB && dateA !== dateB) {
      return dateB.localeCompare(dateA);
    }
    if (dateA && !dateB) return -1;
    if (!dateA && dateB) return 1;
    return 0;
  });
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
    console.log('Existing data/articles.json was left unchanged.');
    return;
  }

  const sources = resolveSources(config);
  if (sources.length === 0) {
    console.error('[ERROR] No valid active news sources found in config.json.');
    console.log('Existing data/articles.json was left unchanged.');
    return;
  }

  const requestedLimit = Number(config.maxArticles);
  const perSourceLimit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.floor(requestedLimit), 1), MAX_ALLOWED_ARTICLES_PER_SOURCE)
    : MAX_ALLOWED_ARTICLES_PER_SOURCE;

  const existingArticles = loadExistingArticles();
  const seenUrls = new Set();
  const seenHeadlines = new Set();

  for (const existing of existingArticles) {
    const urlKey = normalizeUrlKey(existing.externalUrl);
    const headlineKey = normalizeHeadlineKey(existing.headline);
    if (urlKey) seenUrls.add(urlKey);
    if (headlineKey) seenHeadlines.add(headlineKey);
  }

  console.log(`Status: Enabled`);
  console.log(`Active sources: ${sources.length} (limit: ${MAX_ALLOWED_SOURCES})`);
  console.log(`Existing articles in memory: ${existingArticles.length}`);
  console.log(`Per-source fetch limit: up to ${perSourceLimit} (duplicate detection enabled)`);

  const newArticles = [];
  const newSourceTexts = [];
  let totalIncoming = 0;
  let duplicatesSkipped = 0;
  let sourcesSucceeded = 0;
  let sourcesFailed = 0;

  for (const source of sources) {
    try {
      const xml = await fetchRssXml(source.url);
      if (!xml || (!/<item[\s>]/i.test(xml) && !/<entry[\s>]/i.test(xml))) {
        throw new Error('Response did not contain a valid RSS or Atom feed.');
      }

      const sourceName = deriveSourceName(xml, source.url, source.name);
      const { articles, sourceTexts, format } = parseFeedArticles(
        xml,
        perSourceLimit,
        { category: source.category, sourceName },
        existingArticles.length + newArticles.length
      );

      sourcesSucceeded += 1;
      totalIncoming += articles.length;
      let addedFromSource = 0;
      let skippedFromSource = 0;

      for (let i = 0; i < articles.length; i++) {
        const article = articles[i];
        const urlKey = normalizeUrlKey(article.externalUrl);
        const headlineKey = normalizeHeadlineKey(article.headline);

        const isDuplicate =
          (urlKey && seenUrls.has(urlKey)) ||
          (headlineKey && seenHeadlines.has(headlineKey));

        if (isDuplicate) {
          duplicatesSkipped += 1;
          skippedFromSource += 1;
          continue;
        }

        if (urlKey) seenUrls.add(urlKey);
        if (headlineKey) seenHeadlines.add(headlineKey);

        newArticles.push(article);
        newSourceTexts.push(sourceTexts[i]);
        addedFromSource += 1;
      }

      console.log(
        `  [OK] ${sourceName} (${format}): fetched ${articles.length}, added ${addedFromSource} new, skipped ${skippedFromSource} duplicate(s).`
      );
    } catch (error) {
      sourcesFailed += 1;
      const reason =
        error && error.name === 'AbortError'
          ? `Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`
          : error.message;
      console.error(
        `  [ERROR] ${source.name || source.url}: failed to fetch (${reason})`
      );
    }
  }

  console.log(
    `Fetch summary: ${sourcesSucceeded}/${sources.length} source(s) succeeded, ${sourcesFailed} failed, ${totalIncoming} incoming, ${duplicatesSkipped} duplicate(s) skipped, ${newArticles.length} new.`
  );

  if (newArticles.length === 0) {
    console.log('No new unique articles to add. Existing data/articles.json was preserved.');
    return;
  }

  await summarizeArticles(newArticles, newSourceTexts, config);

  const combined = sortByDateDescending([...newArticles, ...existingArticles]);
  writeArticles(combined);

  console.log(
    `Saved ${combined.length} total articles (${newArticles.length} newly added, ${existingArticles.length} preserved) to data/articles.json.`
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main();
}
