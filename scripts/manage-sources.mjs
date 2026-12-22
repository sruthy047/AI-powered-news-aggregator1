import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeUrlKey, validateHttpUrl } from './fetch-news.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.resolve(ROOT_DIR, 'config.json');
const RESULT_PATH = path.resolve(ROOT_DIR, '.source-request-result.md');

const REQUEST_TIMEOUT_MS = 15000;
const MAX_ALLOWED_SOURCES = 8;

function writeResult(status, message, details = []) {
  const lines = [
    `### Source Request ${status === 'ok' ? 'Completed' : 'Rejected'}`,
    '',
    message,
  ];
  if (details.length > 0) {
    lines.push('');
    details.forEach((line) => lines.push(`- ${line}`));
  }
  const output = lines.join('\n') + '\n';
  fs.writeFileSync(RESULT_PATH, output, 'utf8');
  console.log(output);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output, 'utf8');
  }
}

function parseIssueField(body, labels) {
  const text = String(body || '');

  // Support GitHub Issue Form sections: "### Label\nvalue"
  for (const label of labels) {
    const headingRegex = new RegExp(
      `###\\s*${label}\\s*\\r?\\n([\\s\\S]*?)(?=\\r?\\n###\\s|$)`,
      'i'
    );
    const match = text.match(headingRegex);
    if (match) {
      const cleaned = match[1].trim();
      if (cleaned && cleaned !== '_No response_') {
        return cleaned.split(/\r?\n/)[0].trim();
      }
    }
  }

  // Support simple "Key: value" lines
  for (const label of labels) {
    const lineRegex = new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, 'im');
    const match = text.match(lineRegex);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }

  return '';
}

function parseRequestFromEnv() {
  const title = String(process.env.ISSUE_TITLE || '').trim();
  const body = String(process.env.ISSUE_BODY || '').trim();

  let action = parseIssueField(body, ['Action', 'Request Type']).toLowerCase();
  if (!action) {
    if (/\bremove\b/i.test(title)) action = 'remove';
    else action = 'add';
  }
  if (action !== 'add' && action !== 'remove') {
    throw new Error(`Unsupported action "${action}". Use "add" or "remove".`);
  }

  let rawUrl = parseIssueField(body, [
    'Website or RSS Feed URL',
    'RSS Feed URL',
    'Feed URL',
    'Website URL',
    'URL',
  ]);
  if (!rawUrl) {
    const urlMatch = `${title}\n${body}`.match(/https?:\/\/[^\s<>)"']+/i);
    if (urlMatch) rawUrl = urlMatch[0];
  }

  const name = parseIssueField(body, ['Source Name', 'Name']);
  const category = parseIssueField(body, ['Category']);

  return { action, rawUrl, name, category };
}

function getAttribute(tag, attrName) {
  const pattern = new RegExp(
    `${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i'
  );
  const match = tag.match(pattern);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '').trim() : '';
}

function extractFeedLinkFromHtml(html, baseUrl) {
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const rel = getAttribute(tag, 'rel').toLowerCase();
    const type = getAttribute(tag, 'type').toLowerCase();
    const href = getAttribute(tag, 'href');
    if (
      href &&
      rel.includes('alternate') &&
      (type.includes('rss+xml') || type.includes('atom+xml') || type.includes('xml'))
    ) {
      try {
        return new URL(href, baseUrl).href;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function extractTitleFromXml(xml) {
  const match = xml.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return match[1]
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchUrl(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'NOVA-SCIENCE-SourceBot/1.0 (+https://github.com)',
        Accept:
          'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
      },
    });
    if (!validateHttpUrl(response.url || url, { allowPrivate: false })) {
      throw new Error('Submitted URL redirected to an unsupported or restricted address.');
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    const text = await response.text();
    return { text, finalUrl: response.url || url };
  } finally {
    clearTimeout(timeout);
  }
}

async function validateAndResolveFeed(rawUrl) {
  const initialUrl = validateHttpUrl(rawUrl, { allowPrivate: false });
  if (!initialUrl) {
    throw new Error(
      `Invalid URL "${rawUrl}". Please submit a valid public http:// or https:// website or RSS/Atom feed URL.`
    );
  }

  const first = await fetchUrl(initialUrl);
  if (/<item[\s>]/i.test(first.text) || /<entry[\s>]/i.test(first.text)) {
    return {
      feedUrl: first.finalUrl,
      feedTitle: extractTitleFromXml(first.text),
      format: /<entry[\s>]/i.test(first.text) && !/<item[\s>]/i.test(first.text) ? 'Atom' : 'RSS 2.0',
    };
  }

  const discovered = extractFeedLinkFromHtml(first.text, first.finalUrl);
  if (!discovered) {
    throw new Error(
      'The URL did not return a valid RSS/Atom feed, and no alternate feed link was found on the webpage.'
    );
  }

  const validDiscovered = validateHttpUrl(discovered, { allowPrivate: false });
  if (!validDiscovered) {
    throw new Error('Discovered feed URL is invalid or restricted.');
  }

  const second = await fetchUrl(validDiscovered);
  if (!/<item[\s>]/i.test(second.text) && !/<entry[\s>]/i.test(second.text)) {
    throw new Error('The discovered feed URL did not return valid RSS or Atom entries.');
  }

  return {
    feedUrl: second.finalUrl,
    feedTitle: extractTitleFromXml(second.text),
    format:
      /<entry[\s>]/i.test(second.text) && !/<item[\s>]/i.test(second.text) ? 'Atom' : 'RSS 2.0',
  };
}

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

function sanitizeLabel(text, fallback, maxLen = 40) {
  const cleaned = String(text || '').replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

async function main() {
  let request;
  try {
    request = parseRequestFromEnv();
  } catch (error) {
    writeResult('error', error.message);
    process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const maxSources = Number.isFinite(Number(config.maxSources))
    ? Math.min(Math.max(Math.floor(Number(config.maxSources)), 1), MAX_ALLOWED_SOURCES)
    : MAX_ALLOWED_SOURCES;
  const sources = Array.isArray(config.sources) ? [...config.sources] : [];

  if (request.action === 'remove') {
    const targetKey = normalizeUrlKey(request.rawUrl);
    if (!targetKey) {
      writeResult('error', 'Please provide a valid URL to remove.');
      process.exitCode = 1;
      return;
    }

    const index = sources.findIndex((source) => normalizeUrlKey(source.url) === targetKey);
    if (index === -1) {
      writeResult('error', `Source not found in config.json: \`${request.rawUrl}\`.`);
      process.exitCode = 1;
      return;
    }

    const [removed] = sources.splice(index, 1);
    config.sources = sources;
    saveConfig(config);

    writeResult('ok', `Removed **${removed.name || removed.url}** from active news sources.`, [
      `Feed URL: ${removed.url}`,
      `Active sources remaining: ${sources.filter((s) => s.enabled !== false).length} / ${maxSources}`,
    ]);
    return;
  }

  // Action: add
  const activeCount = sources.filter((source) => source && source.enabled !== false).length;
  if (activeCount >= maxSources) {
    writeResult(
      'error',
      `Cannot add a new source because the maximum limit of **${maxSources} active news sources** has been reached. Remove an existing source first.`
    );
    process.exitCode = 1;
    return;
  }

  let resolved;
  try {
    resolved = await validateAndResolveFeed(request.rawUrl);
  } catch (error) {
    writeResult('error', `Validation failed: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const newKey = normalizeUrlKey(resolved.feedUrl);
  const alreadyExists = sources.some((source) => normalizeUrlKey(source.url) === newKey);
  if (alreadyExists) {
    writeResult('error', `This feed is already configured: \`${resolved.feedUrl}\`.`);
    process.exitCode = 1;
    return;
  }

  const fallbackName = new URL(resolved.feedUrl).hostname.replace(/^www\./i, '');
  const derivedName = resolved.feedTitle
    ? resolved.feedTitle.split(/\s*(?:--|\||—|–)\s*/).pop()
    : fallbackName;
  const sourceName = sanitizeLabel(request.name || derivedName, fallbackName, 40);
  const category = sanitizeLabel(
    request.category || config.defaultCategory || 'SCIENCE NEWS',
    'SCIENCE NEWS',
    32
  ).toUpperCase();

  sources.push({
    name: sourceName,
    url: resolved.feedUrl,
    category,
    enabled: true,
  });

  config.sources = sources;
  saveConfig(config);

  writeResult('ok', `Added **${sourceName}** (${resolved.format}) to active news sources.`, [
    `Feed URL: ${resolved.feedUrl}`,
    `Category: ${category}`,
    `Active sources: ${sources.filter((s) => s.enabled !== false).length} / ${maxSources}`,
    'The next scheduled or manual news update workflow will fetch articles from this source automatically.',
  ]);
}

main();
