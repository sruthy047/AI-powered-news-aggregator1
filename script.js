/**
 * NOVA SCIENCE — Static Enhancement Script
 * Attaches resilient image fallback handling if a local asset fails to load.
 */
(function () {
  var images = document.querySelectorAll('.card-image');

  images.forEach(function (img) {
    var media = img.closest('.card-media');
    if (!media) return;

    function showFallback() {
      media.classList.add('is-fallback');
    }

    img.addEventListener('error', showFallback);

    if (img.complete && img.naturalWidth === 0) {
      showFallback();
    }
  });
})();
