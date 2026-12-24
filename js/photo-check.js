/* Corkboard: a quick look at a wine-list photo before it is read.
 *
 *   window.CorkPhotoCheck.assess(blob) -> Promise<{ ok, issue: null|'dark'|'blurry'|'small',
 *                                                   score: { brightness, sharpness, longSide } }>
 *
 * It only speaks up in clear cases, because a false warning is worse than a missed one. It never rejects
 * and never touches the page: if anything goes wrong the photo counts as fine.
 */
(function () {
  'use strict';

  var WORK_SIDE = 512;            // the photo is measured at this size at most
  var MIN_LONG_SIDE = 700;        // original pixels
  var DARK_MEAN = 35;             // very dark overall ...
  var DARK_HIGHLIGHT = 60;        // ... with nothing bright either (pale text on a dark page is bright)
  var BLUR_LIMIT = 0.3;           // sharpness below this is heavy blur
  var TILE = 16;                  // sharpness is judged tile by tile
  var MIN_TILE_CONTRAST = 8;      // grey standard deviation; flatter tiles say nothing about focus
  var MIN_TILES = 12;             // with fewer tiles than this there is nothing to judge
  var TIMEOUT_MS = 4000;

  function fine() { return { ok: true, issue: null, score: { brightness: 0, sharpness: 0, longSide: 0 } }; }

  function viaImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      var done = function () { URL.revokeObjectURL(url); };
      img.onload = function () { done(); resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight }); };
      img.onerror = function () { done(); reject(new Error('decode')); };
      img.src = url;
    });
  }

  function decode(blob) {
    if (typeof window.createImageBitmap !== 'function') return viaImage(blob);
    return window.createImageBitmap(blob, { imageOrientation: 'from-image' }).then(function (bitmap) {
      return { source: bitmap, width: bitmap.width, height: bitmap.height };
    }, function () { return viaImage(blob); });
  }

  function toGrey(picture) {
    var scale = Math.min(1, WORK_SIDE / Math.max(picture.width, picture.height));
    var w = Math.max(1, Math.round(picture.width * scale));
    var h = Math.max(1, Math.round(picture.height * scale));
    var canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    var g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);          // see-through areas count as paper
    g.imageSmoothingQuality = 'high';
    g.drawImage(picture.source, 0, 0, w, h);
    var rgba = g.getImageData(0, 0, w, h).data;
    var grey = new Float32Array(w * h);
    for (var i = 0; i < grey.length; i++) {
      grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    }
    return { grey: grey, w: w, h: h };
  }

  function light(grey) {
    var counts = new Uint32Array(256), sum = 0, i;
    for (i = 0; i < grey.length; i++) { sum += grey[i]; counts[Math.min(255, Math.round(grey[i]))]++; }
    var seen = 0, high = 255;                               // 99th percentile
    while (high > 0 && (seen += counts[high]) < grey.length * 0.01) high--;
    return { mean: sum / grey.length, high: high };
  }

  // Variance of the Laplacian over variance of the grey values, so that contrast and page colour cancel
  // out. Taken per tile, and the crispest tenth decides: blank paper and table tops do not count against
  // a photo whose text is sharp. Returns null when there is too little detail to judge.
  function sharpness(picture) {
    var grey = picture.grey, w = picture.w, h = picture.h, values = [];
    for (var top = 1; top + TILE <= h - 1; top += TILE) {
      for (var left = 1; left + TILE <= w - 1; left += TILE) {
        var sum = 0, squares = 0, lapSum = 0, lapSquares = 0, n = TILE * TILE;
        for (var y = top; y < top + TILE; y++) {
          for (var x = left; x < left + TILE; x++) {
            var i = y * w + x, v = grey[i];
            var lap = grey[i - 1] + grey[i + 1] + grey[i - w] + grey[i + w] - 4 * v;
            sum += v; squares += v * v; lapSum += lap; lapSquares += lap * lap;
          }
        }
        var variance = squares / n - (sum / n) * (sum / n);
        if (variance < MIN_TILE_CONTRAST * MIN_TILE_CONTRAST) continue;
        values.push((lapSquares / n - (lapSum / n) * (lapSum / n)) / variance);
      }
    }
    if (values.length < MIN_TILES) return null;
    values.sort(function (a, b) { return a - b; });
    return values[Math.floor(values.length * 0.9)];
  }

  function measure(picture) {
    var longSide = Math.max(picture.width, picture.height);
    var small = toGrey(picture);
    var brightness = light(small.grey);
    var sharp = sharpness(small);
    var issue = null;
    if (longSide < MIN_LONG_SIDE) issue = 'small';
    else if (brightness.mean < DARK_MEAN && brightness.high < DARK_HIGHLIGHT) issue = 'dark';
    else if (sharp !== null && sharp < BLUR_LIMIT) issue = 'blurry';
    return { ok: !issue, issue: issue, score: { brightness: brightness.mean, sharpness: sharp || 0, longSide: longSide } };
  }

  function assess(blob) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(fine()); }, TIMEOUT_MS);
      function finish(result) { clearTimeout(timer); resolve(result); }
      try {
        decode(blob).then(function (picture) {
          try { finish(measure(picture)); } catch (e) { finish(fine()); }
          if (picture.source && typeof picture.source.close === 'function') picture.source.close();
        }).catch(function () { finish(fine()); });
      } catch (e) { finish(fine()); }
    });
  }

  window.CorkPhotoCheck = { assess: assess };
})();
