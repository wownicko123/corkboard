/* Corkboard standalone: bring your own key.
 *
 * Inside Claude the page asks Claude through the platform (window.claude) and this file does nothing.
 * On a plain website there is no server and no shared key. Instead a visitor may enter their OWN
 * Anthropic API key. It is stored only in this browser (localStorage) and sent only to
 * https://api.anthropic.com, which the page's Content-Security-Policy enforces. The site owner's
 * accounts are never involved.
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
  var API_VERSION = '2023-06-01';
  var MAX_TOKENS = 4096;
  // Which Claude model answers. "fast" is the default; the visitor can switch in the key card.
  // Check https://docs.claude.com/en/docs/about-claude/models before changing these ids.
  var MODELS = {
    fast: { label: 'Claude Haiku 5.5', id: 'claude-haiku-5-5' },
    capable: { label: 'Claude Sonnet 5.5', id: 'claude-sonnet-5-5' }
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
          body: JSON.stringify({ model: MODELS[getModel()].id, max_tokens: MAX_TOKENS, messages: messages })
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

  // The same tolerant reading the platform does: the whole reply, one code fence, or first bracket to last.
  sample.json = function (input, opts) {
    return sample(input, opts).then(function (result) {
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

  sample.limits = function () {
    return Promise.resolve({
      maxPromptBytes: 262144,
      images: { maxCount: 8, maxInputBytes: 5 * 1024 * 1024, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }
    });
  };

  window.claude = {
    use: function (name) { return Promise.resolve(name === 'sample' && getKey() ? sample : null); }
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
    card.hidden = !!key;
    if (status) status.hidden = !key;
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

  render();
})();
