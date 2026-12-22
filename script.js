/**
 * NOVA SCIENCE — Static Feed Loader, Search & Source Management Script
 * - Preserves existing card design and fallback cards in index.html.
 * - Renders all articles stored in ./data/articles.json using safe DOM APIs.
 * - Displays Gemini reading-level summaries when available, else original description.
 * - Provides live client-side search and an Add/Manage Sources dialog linked to GitHub Issues.
 */
(function () {
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var DEFAULT_MAX_SOURCES = 8;
  var MAX_DISPLAY_ARTICLES = 12;

  var allArticles = [];
  var appConfig = {
    maxSources: DEFAULT_MAX_SOURCES,
    githubRepo: '',
    sources: [],
  };
  var lastFocusedBeforeModal = null;
  var latestRequestText = '';

  function isSafeExternalUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    try {
      var parsed = new URL(rawUrl.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_err) {
      return false;
    }
  }

  function normalizeSourceKey(rawUrl) {
    if (!isSafeExternalUrl(rawUrl)) return '';
    try {
      var parsed = new URL(rawUrl.trim());
      parsed.hash = '';
      var host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      var path = parsed.pathname.replace(/\/+$/, '') || '/';
      return host + path + parsed.search;
    } catch (_err) {
      return '';
    }
  }

  function isValidRepoSlug(slug) {
    return typeof slug === 'string' && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(slug.trim());
  }

  function createSvgElement(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(function (key) {
      el.setAttribute(key, attrs[key]);
    });
    return el;
  }

  function buildArrowIcon() {
    var svg = createSvgElement('svg', {
      class: 'card-arrow',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(createSvgElement('path', { d: 'M7 7h10v10' }));
    svg.appendChild(createSvgElement('path', { d: 'M7 17 17 7' }));
    return svg;
  }

  function buildArticleCard(story) {
    var sourceName =
      typeof story.sourceName === 'string' && story.sourceName.trim()
        ? story.sourceName.trim()
        : 'Science News';

    var article = document.createElement('article');
    article.className = 'article-item';

    var link = document.createElement('a');
    link.className = 'article-card';
    link.setAttribute('href', story.externalUrl.trim());
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
    link.setAttribute(
      'aria-label',
      story.headline + ' — read on ' + sourceName + ' (opens in a new tab)'
    );

    var body = document.createElement('div');
    body.className = 'card-body';

    var category = document.createElement('p');
    category.className = 'card-category';
    category.textContent =
      typeof story.category === 'string' && story.category.trim()
        ? story.category.trim()
        : 'SCIENCE NEWS';

    var headline = document.createElement('h2');
    headline.className = 'card-headline';
    headline.textContent = story.headline;

    var description = document.createElement('p');
    description.className = 'card-description';
    var cardText =
      typeof story.summary === 'string' && story.summary.trim()
        ? story.summary.trim()
        : typeof story.description === 'string' && story.description.trim()
          ? story.description.trim()
          : 'Open the original article to read the full story.';
    description.textContent = cardText;

    var footerWrap = document.createElement('div');
    footerWrap.className = 'card-footer-wrap';

    var footer = document.createElement('div');
    footer.className = 'card-footer';

    var dateEl = document.createElement('time');
    dateEl.className = 'card-date';
    if (typeof story.dateTime === 'string' && story.dateTime.trim()) {
      dateEl.setAttribute('datetime', story.dateTime.trim());
    }
    dateEl.textContent =
      typeof story.dateLabel === 'string' && story.dateLabel.trim()
        ? story.dateLabel.trim()
        : 'Date unavailable';

    var cta = document.createElement('span');
    cta.className = 'card-cta';
    cta.textContent = 'Read More ';
    cta.appendChild(buildArrowIcon());

    footer.appendChild(dateEl);
    footer.appendChild(cta);
    footerWrap.appendChild(footer);

    body.appendChild(category);
    body.appendChild(headline);
    body.appendChild(description);
    body.appendChild(footerWrap);

    link.appendChild(body);
    article.appendChild(link);

    return article;
  }

  function getActiveSources() {
    var sources = Array.isArray(appConfig.sources) ? appConfig.sources : [];
    return sources.filter(function (s) {
      return s && s.enabled !== false && isSafeExternalUrl(s.url);
    });
  }

  function updateCollectionCount(shownCount, totalCount) {
    var countEl = document.getElementById('collection-count');
    if (!countEl) return;
    var activeSources = getActiveSources().length;
    var displayTotal = typeof totalCount === 'number' ? totalCount : shownCount;
    var storyText =
      displayTotal > shownCount
        ? shownCount + ' of ' + displayTotal + ' stories'
        : shownCount + ' ' + (shownCount === 1 ? 'story' : 'stories');
    if (activeSources > 0) {
      var sourceLabel = activeSources === 1 ? 'source' : 'sources';
      countEl.textContent = storyText + ' · ' + activeSources + ' ' + sourceLabel;
    } else {
      countEl.textContent = storyText;
    }
  }

  function renderArticles(items) {
    var grid = document.querySelector('.articles-grid');
    var emptyState = document.getElementById('empty-search-state');
    if (!grid) return;

    if (items.length === 0) {
      grid.replaceChildren();
      if (emptyState) emptyState.hidden = false;
      updateCollectionCount(0, 0);
      return;
    }

    if (emptyState) emptyState.hidden = true;
    var visibleItems = items.slice(0, MAX_DISPLAY_ARTICLES);
    var fragment = document.createDocumentFragment();
    visibleItems.forEach(function (story) {
      fragment.appendChild(buildArticleCard(story));
    });
    grid.replaceChildren(fragment);
    updateCollectionCount(visibleItems.length, items.length);
  }

  function applySearchFilter() {
    var input = document.getElementById('article-search');
    var query = input ? input.value.trim().toLowerCase() : '';
    if (!query) {
      renderArticles(allArticles);
      return;
    }

    var filtered = allArticles.filter(function (story) {
      var haystack = [
        story.headline,
        story.summary,
        story.description,
        story.category,
        story.sourceName,
        story.dateLabel,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.indexOf(query) !== -1;
    });

    renderArticles(filtered);
  }

  function showSourceFeedback(kind, message) {
    var feedback = document.getElementById('source-form-feedback');
    if (!feedback) return;
    feedback.className = 'form-feedback ' + (kind === 'error' ? 'is-error' : 'is-ok');
    feedback.textContent = message;
    feedback.hidden = false;
  }

  function buildIssuePayload(action, url, name, category) {
    var titlePrefix = '[Source Request] ';
    var titleAction = action === 'remove' ? 'Remove ' : 'Add ';
    var displayName = name || url;
    var title = titlePrefix + titleAction + displayName;

    var bodyLines = [
      '### Action',
      action,
      '',
      '### Website or RSS Feed URL',
      url,
    ];
    if (name) {
      bodyLines.push('', '### Source Name', name);
    }
    if (category) {
      bodyLines.push('', '### Category', category.toUpperCase());
    }
    var body = bodyLines.join('\n');

    var issueUrl = '';
    if (isValidRepoSlug(appConfig.githubRepo)) {
      issueUrl =
        'https://github.com/' +
        appConfig.githubRepo.trim() +
        '/issues/new?labels=source-request&title=' +
        encodeURIComponent(title) +
        '&body=' +
        encodeURIComponent(body);
    }

    return {
      title: title,
      body: body,
      issueUrl: issueUrl,
      copyText: 'Title: ' + title + '\n\n' + body,
    };
  }

  function presentPreparedRequest(payload, summaryMessage) {
    var issueLink = document.getElementById('github-issue-link');
    var copyBtn = document.getElementById('copy-request-btn');
    var preview = document.getElementById('request-preview');

    latestRequestText = payload.copyText;

    if (issueLink) {
      if (payload.issueUrl) {
        issueLink.setAttribute('href', payload.issueUrl);
        issueLink.hidden = false;
      } else {
        issueLink.hidden = true;
      }
    }

    if (copyBtn) {
      copyBtn.textContent = 'Copy Request';
      copyBtn.hidden = false;
    }

    if (preview) {
      preview.textContent = payload.copyText;
      preview.hidden = false;
    }

    showSourceFeedback('ok', summaryMessage);
  }

  function renderSourcesList() {
    var list = document.getElementById('sources-list');
    var capacity = document.getElementById('sources-capacity');
    if (!list) return;

    var active = getActiveSources();
    var maxSources = Number.isFinite(Number(appConfig.maxSources))
      ? Math.min(Math.max(Math.floor(Number(appConfig.maxSources)), 1), DEFAULT_MAX_SOURCES)
      : DEFAULT_MAX_SOURCES;

    if (capacity) {
      capacity.textContent = active.length + ' / ' + maxSources + ' active RSS and Atom feeds';
    }

    var fragment = document.createDocumentFragment();
    if (active.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'source-item';
      empty.textContent = 'No active sources loaded from config.json.';
      fragment.appendChild(empty);
    } else {
      active.forEach(function (source) {
        var item = document.createElement('li');
        item.className = 'source-item';

        var info = document.createElement('div');
        info.className = 'source-info';

        var nameRow = document.createElement('div');
        nameRow.className = 'source-name-row';

        var nameEl = document.createElement('span');
        nameEl.className = 'source-name';
        nameEl.textContent = source.name || source.url;

        var catEl = document.createElement('span');
        catEl.className = 'source-cat';
        catEl.textContent = source.category || 'SCIENCE NEWS';

        nameRow.appendChild(nameEl);
        nameRow.appendChild(catEl);

        var urlLink = document.createElement('a');
        urlLink.className = 'source-url-link';
        urlLink.setAttribute('href', source.url);
        urlLink.setAttribute('target', '_blank');
        urlLink.setAttribute('rel', 'noopener noreferrer');
        urlLink.textContent = source.url;

        info.appendChild(nameRow);
        info.appendChild(urlLink);

        var removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'source-remove-btn';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', function () {
          var payload = buildIssuePayload(
            'remove',
            source.url,
            source.name || '',
            source.category || ''
          );
          var msg = payload.issueUrl
            ? 'Removal request ready for "' + (source.name || source.url) + '". Click Open GitHub Issue to submit it.'
            : 'Removal request ready. Copy this text and open a new GitHub Issue labeled "source-request".';
          presentPreparedRequest(payload, msg);
        });

        item.appendChild(info);
        item.appendChild(removeBtn);
        fragment.appendChild(item);
      });
    }

    list.replaceChildren(fragment);
    updateCollectionCount(Math.min(allArticles.length, MAX_DISPLAY_ARTICLES), allArticles.length);
  }

  function openModal() {
    var modal = document.getElementById('sources-modal');
    if (!modal) return;
    lastFocusedBeforeModal = document.activeElement;
    renderSourcesList();
    modal.hidden = false;
    var closeBtn = document.getElementById('close-sources-btn');
    if (closeBtn) closeBtn.focus();
  }

  function closeModal() {
    var modal = document.getElementById('sources-modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
  }

  function wireControls() {
    var searchInput = document.getElementById('article-search');
    if (searchInput) {
      searchInput.addEventListener('input', applySearchFilter);
    }

    var clearSearchBtn = document.getElementById('clear-search-btn');
    if (clearSearchBtn && searchInput) {
      clearSearchBtn.addEventListener('click', function () {
        searchInput.value = '';
        applySearchFilter();
        searchInput.focus();
      });
    }

    var openBtn = document.getElementById('open-sources-btn');
    var closeBtn = document.getElementById('close-sources-btn');
    var modal = document.getElementById('sources-modal');

    if (openBtn) openBtn.addEventListener('click', openModal);
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', function (event) {
        if (event.target === modal) {
          closeModal();
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        closeModal();
      }
    });

    var form = document.getElementById('source-request-form');
    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var urlInput = document.getElementById('source-url-input');
        var nameInput = document.getElementById('source-name-input');
        var catInput = document.getElementById('source-category-input');

        var rawUrl = urlInput ? urlInput.value.trim() : '';
        var name = nameInput ? nameInput.value.trim() : '';
        var category = catInput ? catInput.value.trim() : '';

        if (!isSafeExternalUrl(rawUrl)) {
          showSourceFeedback('error', 'Please enter a valid http:// or https:// website or RSS/Atom feed URL.');
          return;
        }

        var active = getActiveSources();
        var maxSources = Number.isFinite(Number(appConfig.maxSources))
          ? Math.min(Math.max(Math.floor(Number(appConfig.maxSources)), 1), DEFAULT_MAX_SOURCES)
          : DEFAULT_MAX_SOURCES;

        if (active.length >= maxSources) {
          showSourceFeedback(
            'error',
            'Maximum limit of ' + maxSources + ' active sources reached. Request removal of an existing source first.'
          );
          return;
        }

        var targetKey = normalizeSourceKey(rawUrl);
        var exists = active.some(function (s) {
          return normalizeSourceKey(s.url) === targetKey;
        });
        if (exists) {
          showSourceFeedback('error', 'This source URL is already in the active sources list.');
          return;
        }

        var payload = buildIssuePayload('add', rawUrl, name, category);
        var msg = payload.issueUrl
          ? 'Source request validated. Click Open GitHub Issue to let GitHub Actions verify the feed and update config.json.'
          : 'Source request validated. Copy the text below and open a GitHub Issue labeled "source-request" (or set "githubRepo" in config.json for one-click submission).';
        presentPreparedRequest(payload, msg);
      });
    }

    var copyBtn = document.getElementById('copy-request-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        if (!latestRequestText || !navigator.clipboard) return;
        navigator.clipboard.writeText(latestRequestText).then(
          function () {
            copyBtn.textContent = 'Copied';
          },
          function () {
            copyBtn.textContent = 'Copy manually above';
          }
        );
      });
    }
  }

  function loadConfig() {
    if (typeof window.fetch !== 'function') return;
    fetch('./config.json', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (cfg) {
        if (!cfg || typeof cfg !== 'object') return;
        appConfig = {
          maxSources: Number.isFinite(Number(cfg.maxSources))
            ? Math.min(Math.max(Math.floor(Number(cfg.maxSources)), 1), DEFAULT_MAX_SOURCES)
            : DEFAULT_MAX_SOURCES,
          githubRepo: typeof cfg.githubRepo === 'string' ? cfg.githubRepo.trim() : '',
          sources: Array.isArray(cfg.sources) ? cfg.sources : [],
        };
        var fallbackCount = document.querySelectorAll('.article-item').length;
        updateCollectionCount(
          allArticles.length > 0 ? Math.min(allArticles.length, MAX_DISPLAY_ARTICLES) : fallbackCount,
          allArticles.length > 0 ? allArticles.length : fallbackCount
        );
      })
      .catch(function (error) {
        console.warn('[NOVA SCIENCE] Could not load config.json:', error.message);
      });
  }

  function loadArticles() {
    if (typeof window.fetch !== 'function') return;

    fetch('./data/articles.json', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function (items) {
        if (!Array.isArray(items)) return;

        var validItems = items.filter(function (story) {
          return (
            story &&
            typeof story.headline === 'string' &&
            story.headline.trim() !== '' &&
            isSafeExternalUrl(story.externalUrl)
          );
        });

        if (validItems.length === 0) return;

        allArticles = validItems;
        applySearchFilter();
      })
      .catch(function (error) {
        console.warn('[NOVA SCIENCE] Using built-in articles:', error.message);
      });
  }

  wireControls();
  loadConfig();
  loadArticles();
})();
