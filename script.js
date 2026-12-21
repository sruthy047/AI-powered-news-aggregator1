/**
 * NOVA SCIENCE — Static Feed Loader & Image Fallback Script
 * Loads up to 10 articles from ./data/articles.json using the existing card layout.
 * Falls back gracefully to the static cards already inside index.html if unavailable.
 */
(function () {
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MAX_ARTICLES = 10;

  function isSafeExternalUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    try {
      var parsed = new URL(rawUrl.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_err) {
      return false;
    }
  }

  function isSafeImageUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    var trimmed = rawUrl.trim();
    if (trimmed.startsWith('./images/')) {
      return !trimmed.includes('..');
    }
    return isSafeExternalUrl(trimmed);
  }

  function attachFallback(img, media) {
    function showFallback() {
      media.classList.add('is-fallback');
    }

    img.addEventListener('error', showFallback);

    if (img.complete && img.naturalWidth === 0) {
      showFallback();
    }
  }

  function bindExistingFallbacks() {
    var images = document.querySelectorAll('.card-image');
    images.forEach(function (img) {
      var media = img.closest('.card-media');
      if (media) {
        attachFallback(img, media);
      }
    });
  }

  function createSvgElement(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(function (key) {
      el.setAttribute(key, attrs[key]);
    });
    return el;
  }

  function buildAtomIcon() {
    var svg = createSvgElement('svg', {
      class: 'fallback-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    svg.appendChild(createSvgElement('circle', { cx: '12', cy: '12', r: '1' }));
    svg.appendChild(
      createSvgElement('path', {
        d: 'M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z',
      })
    );
    svg.appendChild(
      createSvgElement('path', {
        d: 'M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z',
      })
    );
    return svg;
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
    var sourceName = typeof story.sourceName === 'string' && story.sourceName.trim()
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

    var media = document.createElement('div');
    media.className = 'card-media';

    var hasValidImage = isSafeImageUrl(story.image);
    if (hasValidImage) {
      var img = document.createElement('img');
      img.className = 'card-image';
      img.setAttribute('src', story.image.trim());
      img.setAttribute(
        'alt',
        typeof story.imageAlt === 'string' && story.imageAlt.trim()
          ? story.imageAlt.trim()
          : story.headline
      );
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.setAttribute('referrerpolicy', 'no-referrer');
      attachFallback(img, media);
      media.appendChild(img);
    } else {
      media.classList.add('is-fallback');
    }

    var fallback = document.createElement('div');
    fallback.className = 'card-image-fallback';
    fallback.setAttribute('aria-hidden', 'true');
    fallback.appendChild(buildAtomIcon());

    var fallbackLabel = document.createElement('span');
    fallbackLabel.className = 'fallback-label';
    fallbackLabel.textContent = sourceName;
    fallback.appendChild(fallbackLabel);
    media.appendChild(fallback);

    var body = document.createElement('div');
    body.className = 'card-body';

    var category = document.createElement('p');
    category.className = 'card-category';
    category.textContent = typeof story.category === 'string' && story.category.trim()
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
    dateEl.textContent = typeof story.dateLabel === 'string' && story.dateLabel.trim()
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

    link.appendChild(media);
    link.appendChild(body);
    article.appendChild(link);

    return article;
  }

  function loadArticles() {
    var grid = document.querySelector('.articles-grid');
    if (!grid || typeof window.fetch !== 'function') return;

    fetch('./data/articles.json', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function (items) {
        if (!Array.isArray(items)) return;

        var validItems = items
          .filter(function (story) {
            return (
              story &&
              typeof story.headline === 'string' &&
              story.headline.trim() !== '' &&
              isSafeExternalUrl(story.externalUrl)
            );
          })
          .slice(0, MAX_ARTICLES);

        if (validItems.length === 0) return;

        var fragment = document.createDocumentFragment();
        validItems.forEach(function (story) {
          fragment.appendChild(buildArticleCard(story));
        });

        grid.replaceChildren(fragment);
      })
      .catch(function (error) {
        console.warn('[NOVA SCIENCE] Using built-in articles:', error.message);
      });
  }

  bindExistingFallbacks();
  loadArticles();
})();
