/* Corkboard standalone: how the plain website reaches Claude.
 *
 * Inside Claude the page asks Claude through the platform (window.claude) and this file does nothing.
 * On the plain website there are two routes:
 *   1. Corkboard's free scanner (FREE_API): a small capped service run by the site owner. No key here.
 *   2. The visitor's OWN Anthropic API key, stored only in this browser (localStorage) and sent only to
 *      https://api.anthropic.com.
 * The page's Content-Security-Policy allows requests to those two hosts and nowhere else.
 *
 * This file provides the same small interface the AI layer (js/ai.js) expects from Claude:
 *   window.claude.use("sample") -> sample(input, opts), sample.json(input, opts), sample.limits()
 */
(function () {
  'use strict';

  if (window.claude && typeof window.claude.use === 'function') return;   // running inside Claude
  window.CorkStandalone = true;

  var KEY_NAME = 'corkboard_api_key';
  var MODEL_NAME = 'corkboard_model';
  var API_URL = 'https://api.anthropic.com/v1/messages';
  // Corkboard's own free scanner (a small capped service; see the README). Set to '' to switch it off,
  // which leaves "Open in Claude" and the visitor's own key as the ways to scan.
  var FREE_API = 'https://corkboard-wine-k7x2.netlify.app/api/scan';
  var API_VERSION = '2023-06-01';
  var FREE_LEFT_NAME = 'corkboard_free_left';
  // Which Claude model answers. "fast" is the default; the visitor can switch in the key card.
  // Check https://docs.claude.com/en/docs/about-claude/models before changing these ids.
  // Both models think before answering unless told otherwise, and thinking counts toward max_tokens,
  // so a small cap can come back empty. Haiku 5.5 takes thinking "disabled"; Sonnet 5.5 does not,
  // so it runs at low effort with room to spare. `extra` is merged into each request.
  var MODELS = {
    fast: { label: 'Claude Haiku 5.5', id: 'claude-haiku-5-5', maxTokens: 4096, extra: { thinking: { type: 'disabled' } } },
    capable: { label: 'Claude Sonnet 5.5', id: 'claude-sonnet-5-5', maxTokens: 8192, extra: { output_config: { effort: 'low' } } }
  };

  /* ------------------------------------------------------------------ storage (may be blocked) */
  function read(name) { try { return window.localStorage.getItem(name) || ''; } catch (e) { return ''; } }
  function write(name, value) {
    try { window.localStorage.setItem(name, value); return window.localStorage.getItem(name) === value; } catch (e) { return false; }
  }
  function remove(name) { try { window.localStorage.removeItem(name); } catch (e) { /* nothing to remove */ } }
  function getKey() { return read(KEY_NAME).trim(); }
  function getModel() { var m = read(MODEL_NAME); return Object.prototype.hasOwnProperty.call(MODELS, m) ? m : 'fast'; }

  /* ------------------------------------------------------------------ the `sample` stand-in */
  function fail(code, corkMessage, corkRetryable, extra) {
    var e = { code: code, message: code };
    if (corkMessage) { e.corkMessage = corkMessage; e.corkRetryable = !!corkRetryable; }
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) e[k] = extra[k];
    return e;
  }

  function toList(images) {
    if (!images) return [];
    if (typeof Blob !== 'undefined' && images instanceof Blob) return [images];
    return Array.prototype.slice.call(images);
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { reject(fail('image_rejected')); };
      reader.readAsDataURL(blob);
    });
  }

  // Turns an HTTP failure from the API into the error shape js/ai.js understands, with wording for
  // someone using their own key.
  function httpError(status, data) {
    var detail = data && data.error && typeof data.error.message === 'string' ? data.error.message : '';
    if (status === 401 || status === 403) {
      return fail('session_expired', 'Anthropic did not accept that API key. Choose "Change key" at the bottom of the page and paste it again.', false);
    }
    if (status === 429) {
      return fail('rate_limited', 'Your Anthropic key has hit a rate or spend limit. Wait a minute, or check the limits in the Anthropic Console, then try again.', true);
    }
    if (status === 400 && /credit balance|billing/i.test(detail)) {
      return fail('upstream_error', 'Your Anthropic account has no credit left. Add credit in the Anthropic Console, then try again.', false);
    }
    if (status === 404 || (status === 400 && /model/i.test(detail))) {
      return fail('upstream_error', 'Your key cannot use the chosen model. Pick the other model under "Change key", then try again.', false);
    }
    if (status === 413 || (status === 400 && /image/i.test(detail))) return fail('image_rejected');
    if (status === 400) return fail('invalid_request');
    return fail('upstream_error', 'Anthropic had a problem answering. Try again in a moment.', true);
  }

  function sample(input, opts) {
    opts = opts || {};
    return (async function () {
      var key = getKey();
      if (!key) throw fail('not_granted', 'Add your Anthropic API key first, then try again.', false);
      if (opts.signal && opts.signal.aborted) throw fail('cancelled');

      var parts = [];
      var blobs = toList(opts.images);
      for (var i = 0; i < blobs.length; i++) {
        var type = /^image\/(jpeg|png|webp|gif)$/.test(blobs[i].type) ? blobs[i].type : 'image/jpeg';
        parts.push({ type: 'image', source: { type: 'base64', media_type: type, data: await blobToBase64(blobs[i]) } });
      }

      var messages;
      if (typeof input === 'string') {
        messages = [{ role: 'user', content: parts.concat([{ type: 'text', text: input }]) }];
      } else {
        messages = input.map(function (m) { return { role: m.role, content: String(m.content) }; });
        var last = messages[messages.length - 1];
        last.content = parts.concat([{ type: 'text', text: last.content }]);
      }

      var chosen = MODELS[getModel()];
      var response;
      try {
        response = await window.fetch(API_URL, {
          method: 'POST',
          signal: opts.signal,
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': API_VERSION,
            'anthropic-dangerous-direct-browser-access': 'true'   // the API's opt-in for calls made with the user's own key
          },
          body: JSON.stringify(Object.assign({ model: chosen.id, max_tokens: chosen.maxTokens, messages: messages }, chosen.extra))
        });
      } catch (err) {
        if ((err && err.name === 'AbortError') || (opts.signal && opts.signal.aborted)) throw fail('cancelled');
        throw fail('upstream_error', 'Could not reach Anthropic. Check your connection and try again.', true);
      }

      var data = null;
      try { data = await response.json(); } catch (err) { data = null; }
      if (!response.ok) throw httpError(response.status, data);
      if (opts.signal && opts.signal.aborted) throw fail('cancelled');
      if (data && data.stop_reason === 'refusal') throw fail('refused');

      var text = ((data && data.content) || [])
        .filter(function (block) { return block && block.type === 'text' && typeof block.text === 'string'; })
        .map(function (block) { return block.text; }).join('');
      if (!text.trim()) throw fail('empty_completion');

      if (typeof opts.onText === 'function') {
        try { opts.onText({ text: text, delta: text }); } catch (err) { /* a display error must not fail the call */ }
      }
      return { text: text, truncated: data.stop_reason === 'max_tokens', modelTierApplied: opts.modelTier || 'default' };
    })();
  }

  /* ------------------------------------------------------------------ the free scanner (no key) */
  // What one hosted request may weigh. The scanner refuses a body over 5,800,000 characters; base64 adds a
  // third and the prompt needs room, which leaves 4.2 MB of JPEG. Images aim much lower than that, because
  // restaurant upload speeds are often only 1 to 2 Mbit/s.
  var HOSTED_MAX_TOTAL_BYTES = 4200000;
  var HOSTED_TARGET_IMAGE_BYTES = 600000;
  // How long one request may take: the scanner's own 60 seconds and some slack, plus the upload at a slow
  // 400 kbit/s (50 characters a millisecond).
  var HOSTED_WAIT_MS = 75000;
  var HOSTED_CHARS_PER_MS = 50;

  // The footer says how many free scans are left, when the scanner has told us today (UTC).
  var freeText = null;          // the footer sentence's element
  var freeDefault = '';         // its original wording
  function utcDay() { return new Date().toISOString().slice(0, 10); }
  function knownReads() {
    try {
      var saved = JSON.parse(read(FREE_LEFT_NAME));
      return saved && saved.day === utcDay() && typeof saved.reads === 'number' && saved.reads >= 0 ? Math.floor(saved.reads) : null;
    } catch (e) { return null; }
  }
  function knownMonthSpent() {
    try { var saved = JSON.parse(read(FREE_LEFT_NAME)); return !!saved && saved.day === utcDay() && saved.month === true; } catch (e) { return false; }
  }
  var MONTH_SPENT_LINE = 'No free scans left this month.';
  function showFreeLeft(reads) {
    if (!freeText) return;
    freeText.textContent = reads === null ? freeDefault
      : reads === 0 ? 'No free scans left today. They reset at midnight UTC.'
        : reads + (reads === 1 ? ' free scan' : ' free scans') + ' left today.';
  }
  function rememberReads(reads) {
    if (typeof reads !== 'number' || !(reads >= 0)) return;
    write(FREE_LEFT_NAME, JSON.stringify({ day: utcDay(), reads: reads }));
    showFreeLeft(reads);        // shown even when storage is blocked
  }
  function rememberMonthSpent() {
    write(FREE_LEFT_NAME, JSON.stringify({ day: utcDay(), reads: 0, month: true }));
    if (freeText) freeText.textContent = MONTH_SPENT_LINE;
  }
  var OTHER_WAYS = ' To keep going now, open Corkboard in Claude or add your own API key under "Other ways to scan".';
  function revealOtherWays() { var c = document.getElementById('keyCard'); if (c) c.hidden = false; }

  function sampleHosted(input, opts) {
    opts = opts || {};
    return (async function () {
      if (typeof input !== 'string') throw fail('invalid_request');
      if (opts.signal && opts.signal.aborted) throw fail('cancelled');
      var images = [];
      var blobs = toList(opts.images);
      for (var i = 0; i < blobs.length; i++) {
        var type = /^image\/(jpeg|png|webp)$/.test(blobs[i].type) ? blobs[i].type : 'image/jpeg';
        images.push({ media_type: type, data: await blobToBase64(blobs[i]) });
      }
      var body = JSON.stringify(images.length ? { prompt: input, images: images } : { prompt: input });
      if (opts.signal && opts.signal.aborted) throw fail('cancelled');
      if (window.navigator && window.navigator.onLine === false) {
        throw fail('upstream_error', 'You seem to be offline. Check your connection, then try again.', true);
      }
      // One controller for both Stop and the time limit, covering the upload and the reading of the answer.
      var controller = new AbortController(), timedOut = false;
      var onStop = function () { controller.abort(); };
      if (opts.signal) opts.signal.addEventListener('abort', onStop);
      var timer = setTimeout(function () { timedOut = true; controller.abort(); }, HOSTED_WAIT_MS + Math.ceil(body.length / HOSTED_CHARS_PER_MS));
      var response = null, data = null;
      try {
        response = await window.fetch(FREE_API, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'content-type': 'application/json' },
          body: body
        });
        data = await response.json();
      } catch (err) {
        if (opts.signal && opts.signal.aborted) throw fail('cancelled');
        if (timedOut) throw fail('upstream_error', 'The free scanner took too long to answer. The signal may be weak. Try again.', true);
        if (!response) throw fail('upstream_error', 'Could not reach the free scanner. Check your connection and try again.', true);
        // An unreadable error page still has a status to go by; a good status with half a body does not.
        if (response.ok) throw fail('upstream_error', 'The connection dropped before the answer arrived. Try again.', true);
      } finally {
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onStop);
      }
      var left = data && data.left ? data.left.reads : null;
      if (response.ok) rememberReads(left);       // counted by the scanner even if the visitor has since cancelled
      else if (response.status === 429 && data && data.error === 'daily_limit') rememberReads(data.scope === 'visitor' ? 0 : left);
      var monthSpent = response.status === 429 && !!data && data.error === 'monthly_limit';
      if (monthSpent) rememberMonthSpent();
      if (opts.signal && opts.signal.aborted) throw fail('cancelled');
      if (!response.ok) {
        var code = data && data.error;
        if (monthSpent) {
          revealOtherWays();
          throw fail('rate_limited', 'Free scans are used up for this month. To keep going, open Corkboard in Claude or add your own API key under "Other ways to scan".', false);
        }
        if (response.status === 429 && code === 'daily_limit') {
          revealOtherWays();
          throw fail('rate_limited', (data.scope === 'site'
            ? "Corkboard's free scans for today are all used up. They reset at midnight UTC."
            : 'You have used your free scans for today. They reset at midnight UTC.') + OTHER_WAYS, false);
        }
        if (response.status === 429) throw fail('rate_limited', 'Too many requests in a short time. Wait a minute, then try again.', true);
        if (response.status === 422) throw fail('refused');
        if (response.status === 413) throw fail('image_rejected', 'Those photos are too large to send together. Try one page at a time.', false);
        if (code === 'bad_image') throw fail('image_rejected');
        if (response.status >= 500) {
          revealOtherWays();
          throw fail('upstream_error', 'The free scanner is busy or switched off right now. Try again in a moment.' + OTHER_WAYS, true);
        }
        throw fail('upstream_error', 'The free scanner did not accept that request. Reload the page and try again.', false);
      }
      var text = data && typeof data.text === 'string' ? data.text : '';
      if (!text.trim()) throw fail('empty_completion');
      if (typeof opts.onText === 'function') {
        try { opts.onText({ text: text, delta: text }); } catch (err) { /* a display error must not fail the call */ }
      }
      return { text: text, truncated: !!data.truncated, modelTierApplied: opts.modelTier || 'default' };
    })();
  }

  // The same tolerant reading the platform does: the whole reply, one code fence, or first bracket to last.
  function withJson(ask) {
   ask.json = function (input, opts) {
    return ask(input, opts).then(function (result) {
      var text = result.text;
      var tries = [text.trim()];
      var fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (fence) tries.push(fence[1].trim());
      var start = text.search(/[{\[]/);
      var end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
      if (start >= 0 && end > start) tries.push(text.slice(start, end + 1));
      if (!result.truncated) {
        for (var i = 0; i < tries.length; i++) {
          try { return JSON.parse(tries[i]); } catch (err) { /* try the next reading */ }
        }
      }
      throw fail('invalid_json', '', false, { text: text });
    });
   };
   ask.limits = function () {
    // The Claude models used here read an image of up to 2,576 pixels on its long side and about 3.7 megapixels as it is,
    // so a photo goes as one or two large pieces, one photo per request. Fewer cuts keep a wine and its price together.
    var images = { maxCount: 2, maxPixels: 3600000, maxEdge: 2576, maxInputBytes: 5 * 1024 * 1024, mediaTypes: ['image/jpeg', 'image/png', 'image/webp'] };
    if (ask === sampleHosted) { images.maxTotalBytes = HOSTED_MAX_TOTAL_BYTES; images.targetImageBytes = HOSTED_TARGET_IMAGE_BYTES; }
    return Promise.resolve({ maxPromptBytes: 262144, images: images });
   };
   return ask;
  }
  withJson(sample);
  withJson(sampleHosted);

  // A saved key wins; otherwise the free scanner answers; with neither, the AI layer reports "unavailable".
  window.claude = {
    use: function (name) {
      if (name !== 'sample') return Promise.resolve(null);
      return Promise.resolve(getKey() ? sample : (FREE_API ? sampleHosted : null));
    }
  };

  /* ------------------------------------------------------------------ the key card */
  var card = document.getElementById('keyCard');
  var form = document.getElementById('keyForm');
  var input = document.getElementById('keyInput');
  var errorLine = document.getElementById('keyError');
  var modelSelect = document.getElementById('modelSelect');
  var status = document.getElementById('keyStatus');
  var statusText = document.getElementById('keyStatusText');
  var changeBtn = document.getElementById('keyChange');
  var removeBtn = document.getElementById('keyRemove');
  if (!card || !form || !input) return;

  function showError(message) {
    if (!errorLine) return;
    errorLine.textContent = message || '';
    errorLine.hidden = !message;
  }

  function render() {
    var key = getKey();
    if (modelSelect) modelSelect.value = getModel();
    card.hidden = !!key || !!FREE_API;             // with the free scanner on, the other ways stay folded away
    if (status) status.hidden = !key;
    var free = document.getElementById('freeStatus');
    if (free) free.hidden = !!key || !FREE_API;
    if (key && statusText) {
      statusText.textContent = 'Scans use your Anthropic key ending ' + key.slice(-4) + ' with ' + MODELS[getModel()].label + '.';
    }
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = input.value.trim();
    if (value.length < 20 || /\s/.test(value)) {
      showError('That does not look like an Anthropic API key. Paste the whole key; it starts with sk-ant-.');
      return;
    }
    if (modelSelect) write(MODEL_NAME, modelSelect.value);
    if (!write(KEY_NAME, value)) {
      showError('This browser is blocking storage, so the key cannot be kept. Leave private browsing and try again.');
      return;
    }
    input.value = '';
    window.location.reload();   // the AI layer checks for a key once, when the page loads
  });

  if (modelSelect) {
    modelSelect.addEventListener('change', function () { if (getKey()) { write(MODEL_NAME, modelSelect.value); render(); } });
  }
  if (changeBtn) {
    changeBtn.addEventListener('click', function () {
      showError('');
      card.hidden = false;
      var alt = document.getElementById('keyAlt');
      if (alt) alt.open = true;
      input.focus();
    });
  }
  if (removeBtn) {
    removeBtn.addEventListener('click', function () { remove(KEY_NAME); window.location.reload(); });
  }

  freeText = document.querySelector('#freeStatus > span');
  if (freeText) {
    freeDefault = freeText.textContent;
    showFreeLeft(knownReads());
    if (knownMonthSpent()) freeText.textContent = MONTH_SPENT_LINE;
  }

  var moreBtn = document.getElementById('moreWays');
  if (moreBtn) {
    moreBtn.addEventListener('click', function () {
      card.hidden = false;
      try { card.scrollIntoView({ block: 'start' }); } catch (err) { /* older browsers */ }
      var title = document.getElementById('keyTitle');       // so keyboard and screen reader users land there too
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
    });
  }

  render();
})();
