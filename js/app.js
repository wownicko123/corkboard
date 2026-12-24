/* Corkboard - app logic for the page shell in index.html.
   Plain browser script: no modules, no dependencies, no build step.
   Every AI request goes through window.CorkAI (js/ai.js). Markup and class names follow docs/CONTRACT.md. */

// Tip link. While this is empty the "Tip jar" link and the coffee card stay hidden.
// Set it to a full https:// address (for example your Buy Me a Coffee page) to show both.
const COFFEE_URL = "https://buymeacoffee.com/nickgardnei";

(function () {
  'use strict';

  /* ------------------------------------------------------------------ constants */

  const MAX_PHOTOS = 3;
  const PICKS_KEY = 'corkboard_saved_picks';       // same key as the previous version: old picks keep loading
  const SESSION_KEY = 'corkboard_session_v1';      // in-progress state for this tab (never photos)
  const SITE_URL = 'https://wownicko123.github.io/corkboard/';
  const LIST_KEY = 'corkboard_last_list_v1';       // the last list read, so it survives closing the page (never photos)
  const LIST_TTL = 6 * 60 * 60 * 1000;             // how long that list is offered again
  const FORGOT_KEY = 'corkboard_list_forgotten';   // when the last list the viewer chose to forget was read (a time, nothing else)
  const MAX_PICKS = 200;                           // saving and restoring stop here; a longer stored list is left alone
  const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
  const OLD_NO_DISH = 'no specific dish given - general dinner';   // placeholder the previous version stored for an empty dish
  const TIP_URL = /^https:\/\/\S+$/i.test(String(COFFEE_URL)) ? String(COFFEE_URL) : '';

  // Static markup kept from the original app. It is the only HTML string in this file and holds no user data.
  const POUR_ANIM = `<div class="pour-anim"><svg viewBox="0 0 60 90" width="56" height="84" xmlns="http://www.w3.org/2000/svg">
  <rect class="pour-stream" x="28.5" y="0" width="3" height="24" rx="1.5" fill="#c6a15b"/>
  <path class="glass-outline" d="M14 26 C14 44 21 50 30 50 C39 50 46 44 46 26 Z" fill="none" stroke="#c6a15b" stroke-width="2"/>
  <defs><clipPath id="bowlClip"><path d="M14 26 C14 44 21 50 30 50 C39 50 46 44 46 26 Z"/></clipPath></defs>
  <rect class="wine-fill" x="12" y="50" width="36" height="0" fill="#8b2635" clip-path="url(#bowlClip)"/>
  <line x1="30" y1="50" x2="30" y2="70" stroke="#c6a15b" stroke-width="2"/>
  <line x1="30" y1="70" x2="30" y2="78" stroke="#c6a15b" stroke-width="2"/>
  <line x1="17" y1="78" x2="43" y2="78" stroke="#c6a15b" stroke-width="2" stroke-linecap="round"/>
</svg></div>`;

  /* ------------------------------------------------------------------ small helpers */

  const $ = (id) => document.getElementById(id);

  function str(value, max) {
    const s = value == null ? '' : String(value).trim();
    return max && s.length > max ? s.slice(0, max) : s;
  }

  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  let idSeq = 0;
  const newId = (prefix) => prefix + Date.now().toString(36) + (++idSeq).toString(36);

  // Element builder. Text always goes in as text nodes, so nothing from the AI, storage or file names is parsed as HTML.
  function el(tag, attrs, kids) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((key) => {
        const v = attrs[key];
        if (v == null || v === false) return;
        if (key === 'class') node.className = v;
        else if (key === 'onclick') node.addEventListener('click', v);
        else if (key === 'disabled') node.disabled = true;
        else node.setAttribute(key, v === true ? '' : String(v));
      });
    }
    (kids || []).forEach((kid) => { if (kid != null && kid !== false) node.append(kid); });
    return node;
  }

  const button = (cls, label, onclick, extra) =>
    el('button', Object.assign({ type: 'button', class: cls, onclick: onclick }, extra || {}), [label]);

  function readStore(area, key) {
    try { return window[area].getItem(key); } catch (err) { return null; }
  }
  function writeStore(area, key, value) {
    try { window[area].setItem(key, value); return true; } catch (err) { return false; }
  }

  function dropStore(area, key) {
    try { window[area].removeItem(key); return true; } catch (err) { return false; }
  }

  /* ------------------------------------------------------------------ currency */

  // Best guess at the diner's currency from the device locale. Used for the budget chips, the sample list and
  // as a hint to the AI for prices printed without a symbol. A symbol printed on the list always wins.
  function detectFallbackCurrency() {
    try {
      const map = {
        GB: 'GBP (£)', US: 'USD ($)', CA: 'CAD (C$)', AU: 'AUD (A$)', NZ: 'NZD (NZ$)',
        IE: 'EUR (€)', DE: 'EUR (€)', FR: 'EUR (€)', IT: 'EUR (€)', ES: 'EUR (€)', NL: 'EUR (€)',
        PT: 'EUR (€)', AT: 'EUR (€)', BE: 'EUR (€)', GR: 'EUR (€)', FI: 'EUR (€)', LU: 'EUR (€)',
        MT: 'EUR (€)', CY: 'EUR (€)', EE: 'EUR (€)', LV: 'EUR (€)', LT: 'EUR (€)', SK: 'EUR (€)',
        SI: 'EUR (€)', HR: 'EUR (€)',
        JP: 'JPY (¥)', CN: 'CNY (¥)', IN: 'INR (₹)', CH: 'CHF (CHF)',
        SE: 'SEK (kr)', NO: 'NOK (kr)', DK: 'DKK (kr)',
        ZA: 'ZAR (R)', SG: 'SGD (S$)', HK: 'HKD (HK$)', AE: 'AED (AED)',
        MX: 'MXN (MX$)', BR: 'BRL (R$)'
      };
      const locales = [];
      if (navigator.languages && navigator.languages.length) locales.push.apply(locales, navigator.languages);
      if (navigator.language) locales.unshift(navigator.language);
      for (let i = 0; i < locales.length; i++) {
        const locale = String(locales[i] || '');
        let region = '';
        const m = locale.match(/[-_]([A-Za-z]{2})(?:[-_]|$)/);
        if (m) region = m[1].toUpperCase();
        else if (i === 0) {
          // "ja", "sv", "de": ask the browser for the most likely region of a bare language tag
          try { region = (new Intl.Locale(locale).maximize().region || '').toUpperCase(); } catch (err) { region = ''; }
        }
        if (region && map[region]) return map[region];
        if (region) break;
      }
      return 'USD ($)';
    } catch (err) {
      return 'USD ($)';
    }
  }

  // Budget tiers (low / high edges) and the factor used to price the sample list, per currency.
  // style: 'pre' = £40, 'pre_sp' = CHF 40, 'post' = 400 kr
  const MONEY_TABLE = {
    USD: { low: 40, high: 70, factor: 1, round: 1 },
    GBP: { low: 40, high: 70, factor: 1, round: 1 },
    EUR: { low: 40, high: 70, factor: 1, round: 1 },
    CHF: { low: 40, high: 70, factor: 1, round: 1, style: 'pre_sp' },
    CAD: { low: 55, high: 95, factor: 1.4, round: 1 },
    AUD: { low: 65, high: 110, factor: 1.6, round: 1 },
    NZD: { low: 70, high: 120, factor: 1.7, round: 1 },
    SGD: { low: 80, high: 130, factor: 2, round: 1 },
    JPY: { low: 6000, high: 10000, factor: 160, round: 100 },
    CNY: { low: 300, high: 600, factor: 8, round: 10 },
    INR: { low: 3000, high: 6000, factor: 90, round: 50 },
    SEK: { low: 500, high: 900, factor: 12, round: 5, style: 'post' },
    NOK: { low: 500, high: 900, factor: 12, round: 5, style: 'post' },
    DKK: { low: 350, high: 600, factor: 8, round: 5, style: 'post' },
    ZAR: { low: 400, high: 800, factor: 12, round: 10 },
    HKD: { low: 400, high: 700, factor: 9, round: 10 },
    AED: { low: 200, high: 350, factor: 4.5, round: 5, style: 'pre_sp' },
    MXN: { low: 800, high: 1500, factor: 20, round: 10 },
    BRL: { low: 250, high: 450, factor: 6, round: 5 }
  };

  function currencyInfo() {
    const hint = detectFallbackCurrency();
    const code = hint.slice(0, 3);
    const symbolMatch = hint.match(/\(([^)]+)\)/);
    const row = MONEY_TABLE[code] || MONEY_TABLE.USD;
    return {
      hint: hint, code: code, symbol: symbolMatch ? symbolMatch[1] : '$',
      low: row.low, high: row.high, factor: row.factor, round: row.round, style: row.style || 'pre'
    };
  }

  function formatNumber(n) {
    if (Math.round(n) !== n) return n.toFixed(2);
    try { return n.toLocaleString('en-US'); } catch (err) { return String(n); }
  }

  function formatMoney(n, cur) {
    const num = formatNumber(n);
    if (cur.style === 'post') return num + ' ' + cur.symbol;
    if (cur.style === 'pre_sp') return cur.symbol + ' ' + num;
    return cur.symbol + num;
  }

  function budgetLabel(tier, cur) {
    const lo = formatMoney(cur.low, cur), hi = formatMoney(cur.high, cur);
    if (tier === 'low') return 'Under ' + lo;
    if (tier === 'high') return hi + ' and up';
    if (tier === 'mid') {
      if (cur.style === 'post') return formatNumber(cur.low) + ' to ' + hi;
      if (cur.style === 'pre_sp') return lo + ' to ' + formatNumber(cur.high);
      return lo + ' to ' + hi;
    }
    return 'Any';
  }

  // Plain phrase handed to CorkAI ('' means no budget limit).
  function budgetPhrase(tier, cur) {
    const lo = formatMoney(cur.low, cur), hi = formatMoney(cur.high, cur);
    if (tier === 'low') return 'under ' + lo + ' a bottle';
    if (tier === 'mid') return 'between ' + lo + ' and ' + hi + ' a bottle';
    if (tier === 'high') return hi + ' or more a bottle';
    return '';
  }

  /* ------------------------------------------------------------------ DOM refs and state */

  const dom = {
    banner: $('aiBanner'),
    stepper: $('stepper'),
    picksLink: $('picksLink'),
    picksCount: $('picksCount'),
    tipLink: $('tipLink'),
    step1: $('step1'),
    savedList: $('savedList'),
    captureArea: $('captureArea'),
    cameraInput: $('cameraInput'),
    libraryInput: $('libraryInput'),
    filesInput: $('filesInput'),
    photoStrip: $('photoStrip'),
    sampleBtn: $('sampleBtn'),
    photoNotes: $('photoNotes'),
    toStep2: $('toStep2'),
    readStatus: $('readStatus'),
    dish: $('mealInput'),
    prefChips: $('prefChips'),
    budgetChips: $('budgetChips'),
    verbosity: $('verbosityToggle'),
    toStep3: $('toStep3'),
    backTo1: $('backTo1'),
    results: $('resultsInner'),
    toasts: $('toastRegion')
  };
  const stepDots = Array.prototype.slice.call(document.querySelectorAll('#stepper [data-step]'));

  const money = currencyInfo();
  const ui = { step: 1, picksOpen: false };
  const form = { prefs: new Set(), budget: 'any', verbosity: 'full' };

  let photos = [];                 // { id, blob, url, sample, issue }
  let photoSeq = 0;
  let pendingAdds = 0;             // files still being checked
  let addChain = Promise.resolve();
  let lastSource = 'library';      // which picker the "add another page" tile opens

  let read = null;                 // list reading job: { id, status: 'busy'|'done'|'error', ... } for the current photos
  let offeringList = false;        // step 1 shows "Tonight's list is still here"; decided once, at boot
  let run = null;                  // pairing in flight: { phase: 'reading'|'pairing', ctl }
  let results = null;              // last recommendations: { key, readId, dish, recommendations, note }
  let lastError = null;            // error shown in step 3: { message, retryable, backTo }

  let picks = [];                  // saved picks; this in-memory copy is the fallback when storage is missing
  const enriching = new Set();     // ids of picks whose details are still being looked up

  /* ------------------------------------------------------------------ toasts */

  const liveToasts = [];

  function toast(message, action) {
    const region = dom.toasts || document.body;
    for (let i = liveToasts.length - 1; i >= 0; i--) {
      if (liveToasts[i].message === message) liveToasts[i].close();
    }
    const node = el('div', { class: 'toast' }, [message]);
    const entry = { message: message, close: close };
    let timer = 0;
    function close() {
      clearTimeout(timer);
      node.remove();
      const at = liveToasts.indexOf(entry);
      if (at !== -1) liveToasts.splice(at, 1);
    }
    if (action) {
      node.append(' ', button('link-btn', action.label, () => { close(); action.run(); }));
    }
    region.append(node);
    liveToasts.push(entry);
    while (liveToasts.length > 3) liveToasts[0].close();
    timer = setTimeout(close, action ? 6000 : 4000);
    return close;
  }

  /* ------------------------------------------------------------------ errors */

  function appError(code, message, retryable) {
    return { code: code, message: message, retryable: !!retryable };
  }

  // CorkAIError carries .code, a friendly .message we show as it is, and .retryable. Anything else is a bug
  // somewhere: show a generic sentence and allow a manual retry.
  function normaliseError(err) {
    if (err && typeof err.code === 'string' && typeof err.message === 'string' && err.message) {
      return appError(err.code, err.message, err.retryable);
    }
    if (err && err.name === 'AbortError') return appError('cancelled', 'Stopped.', false);
    try { console.warn('Corkboard: unexpected error', err); } catch (e) { /* no console */ }
    return appError('failed', 'Something went wrong. Please try again.', true);
  }

  function missingAI() {
    return appError('unavailable', 'Corkboard needs Claude to read a wine list. Open this page in the Claude app or on claude.ai and try again.', false);
  }

  /* ------------------------------------------------------------------ AI availability banner */

  function showBanner(text, warn, withRecheck) {
    const box = dom.banner;
    if (!box) return;
    box.textContent = '';
    if (!text) { box.hidden = true; return; }
    box.className = warn ? 'notice notice-warn' : 'notice';
    box.append(text);
    if (withRecheck) {
      const again = button('link-btn', 'Check again', () => {
        again.disabled = true;
        again.textContent = 'Checking...';
        checkAI();
      });
      box.append(' ', again);
    }
    box.hidden = false;
  }

  // On the standalone website (js/byok.js sets CorkStandalone) scanning runs on the visitor's own API key.
  const STANDALONE = !!window.CorkStandalone;
  const UNAVAILABLE_TEXT = STANDALONE
    ? 'To scan a wine list, open Corkboard in Claude (no key needed) or add your own Anthropic API key below.'
    : 'Corkboard needs Claude to read a wine list, and Claude is not available in this view. '
      + 'Open Corkboard in the Claude app or on claude.ai to scan a list. Your saved picks still work here.';
  const NO_IMAGES_TEXT = STANDALONE ? UNAVAILABLE_TEXT
    : 'Claude cannot receive photos in this view, so Corkboard cannot read a wine list here. '
      + 'Open Corkboard in the Claude app or on claude.ai to scan a list.';

  // Asks the AI layer whether it can run in this view. This is a capability check, not an AI request.
  function checkAI() {
    const ai = window.CorkAI;
    if (!ai || typeof ai.status !== 'function') { showBanner(UNAVAILABLE_TEXT, true, false); return; }
    let pending;
    try { pending = Promise.resolve(ai.status()); } catch (err) { pending = Promise.reject(err); }
    pending.then((s) => {
      if (!s || !s.available) showBanner(UNAVAILABLE_TEXT, true, false);
      else if (s.images === false) showBanner(NO_IMAGES_TEXT, true, false);
      else showBanner('');
    }, () => showBanner(UNAVAILABLE_TEXT, true, false));
  }

  /* ------------------------------------------------------------------ photos */

  function looksLikeImage(file) {
    if (!file) return false;
    if (file.type) return /^image\//i.test(file.type);
    return /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(file.name || '');
  }

  const shortName = (file) => {
    const name = str(file && file.name) || 'That file';
    return name.length > 40 ? name.slice(0, 37) + '...' : name;
  };

  // A picture from a canvas as a Blob, or null. Not canvas.toBlob: Chromium lets that wait for an idle moment, about a
  // second each time, while this takes a few milliseconds.
  function canvasBlob(canvas, type, quality) {
    try {
      const url = canvas.toDataURL(type, quality);
      const bin = atob(url.slice(url.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bin.length ? new Blob([bytes], { type: url.slice(5, url.indexOf(';')) }) : null;
    } catch (err) { return null; }
  }

  // Small preview so three full-size camera photos do not sit decoded in memory. The original blob is what the AI gets.
  function makeThumb(img) {
    return new Promise((resolve) => {
      try {
        const longest = Math.max(img.naturalWidth, img.naturalHeight);
        if (longest <= 800) { resolve(''); return; }
        const scale = 480 / longest;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = canvasBlob(canvas, 'image/jpeg', 0.8);
        resolve(blob ? URL.createObjectURL(blob) : '');
      } catch (err) { resolve(''); }
    });
  }

  // Resolves to a photo record, or null when the browser cannot decode the file as an image.
  function makePhoto(file) {
    return new Promise((resolve) => {
      let url = '';
      try { url = URL.createObjectURL(file); } catch (err) { resolve(null); return; }
      const img = new Image();
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); resolve(null); return; }
        makeThumb(img).then((thumbUrl) => {
          if (thumbUrl) { URL.revokeObjectURL(url); url = thumbUrl; }
          resolve({ id: ++photoSeq, blob: file, url: url, sample: false });
        });
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  function queueFiles(fileList, source) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return addChain;
    pendingAdds += files.length;
    syncNextButton();
    addChain = addChain.then(() => addFiles(files, source)).catch(() => {});
    return addChain;
  }

  async function addFiles(files, source) {
    const skipped = [], broken = [], fresh = [];
    let added = 0, overflow = 0;
    for (const file of files) {
      try {
        if (!looksLikeImage(file)) { skipped.push(file); continue; }
        if (photos.length >= MAX_PHOTOS) { overflow++; continue; }
        const photo = await makePhoto(file);
        if (!photo) { broken.push(file); continue; }
        if (photos.length >= MAX_PHOTOS) { URL.revokeObjectURL(photo.url); overflow++; continue; }
        photos.push(photo);
        fresh.push(photo);
        added++;
      } finally {
        pendingAdds = Math.max(0, pendingAdds - 1);
      }
    }
    if (added) { lastSource = source === 'camera' ? 'camera' : 'library'; photosChanged(); }
    else syncNextButton();
    fresh.forEach(checkPhoto);
    if (overflow) toast('Only ' + MAX_PHOTOS + ' photos fit. Remove one to add another.');
    const heic = broken.length && broken.every((file) => /^image\/hei[cf]/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || ''));
    if (heic) toast("This device can't open HEIC photos. Take the photo with the camera button here, or save it as a JPEG and choose that instead.");
    else if (broken.length === 1) toast("Couldn't open \u201c" + shortName(broken[0]) + '\u201d as a photo. Try a JPEG or PNG.');
    else if (broken.length > 1) toast("Couldn't open " + broken.length + ' of those as photos. Try JPEG or PNG.');
    if (skipped.length === 1) toast('\u201c' + shortName(skipped[0]) + '\u201d is not a photo, so it was skipped.');
    else if (skipped.length > 1) toast(skipped.length + ' files were not photos, so they were skipped.');
  }

  function removePhoto(id) {
    const at = photos.findIndex((p) => p.id === id);
    if (at === -1) return;
    URL.revokeObjectURL(photos[at].url);
    photos.splice(at, 1);
    photosChanged();
    const removeButtons = dom.photoStrip.querySelectorAll('.photo-remove');
    if (removeButtons.length) removeButtons[Math.min(at, removeButtons.length - 1)].focus();
    else focusNode($('step1Title'));
  }

  function clearPhotos() {
    photos.forEach((p) => URL.revokeObjectURL(p.url));
    photos = [];
  }

  // The list we read (and anything derived from it) belongs to one exact set of photos.
  function photosChanged() {
    cancelRun();
    dropRead();
    lastError = null;
    if (photos.length) dropCameraNote();
    renderPhotos();
    renderReadStatus();
    persist();
  }

  function syncNextButton() {
    if (dom.toStep2) dom.toStep2.disabled = photos.length === 0 || pendingAdds > 0;
  }

  function renderPhotos() {
    const strip = dom.photoStrip;
    strip.textContent = '';
    photos.forEach((photo, i) => {
      const n = i + 1;
      strip.append(el('figure', { class: 'photo-thumb', 'data-photo': photo.id }, [
        el('img', { src: photo.url, alt: 'Wine list photo ' + n, draggable: 'false' }),
        photo.sample ? el('figcaption', { class: 'sample-tag' }, ['Sample list']) : null,
        button('photo-remove', '\u00d7', () => removePhoto(photo.id), { 'aria-label': 'Remove photo ' + n })
      ]));
    });
    if (photos.length && photos.length < MAX_PHOTOS) {
      // A <label> for one of the hidden file inputs, so the browser opens the picker itself (camera again after a camera shot).
      strip.append(el('label', { class: 'photo-add', for: lastSource === 'camera' ? 'cameraInput' : 'libraryInput' }, ['Add another page']));
    }
    strip.hidden = photos.length === 0;
    syncNextButton();
    renderSavedList();
    renderPhotoNotes();
  }

  /* A gentle hint when a photo looks hard to read (js/photo-check.js, optional). It never blocks anything. */
  const PHOTO_ISSUES = {
    dark: { tag: 'Dark', note: 'That photo looks dark. A brighter shot reads more reliably.' },
    blurry: { tag: 'Blurry', note: 'That photo looks blurry. Hold steady and retake it if the names are hard to read.' },
    small: { tag: 'Small', note: 'That photo is small. Get closer so the names are readable.' }
  };

  let checking = Promise.resolve();                // one photo at a time: each check opens the whole photo, and phones have little memory
  function checkPhoto(photo) {
    const checker = window.CorkPhotoCheck;
    if (!checker || typeof checker.assess !== 'function') return;
    const giveUp = () => new Promise((resolve) => setTimeout(resolve, 5000));       // a check that hangs must not hold up the next one
    checking = checking.then(() => (photos.indexOf(photo) === -1 ? null : Promise.race([checker.assess(photo.blob), giveUp()]))).then((res) => {
      if (!res || res.ok !== false || !Object.prototype.hasOwnProperty.call(PHOTO_ISSUES, res.issue)) return;
      photo.issue = res.issue;
      if (photos.indexOf(photo) !== -1) renderPhotoNotes();        // it may have been removed in the meantime
    }).catch(() => { /* only a hint: carry on without it */ });
  }

  // Marks thumbnails in place, so keyboard focus in the strip is kept, and shows each kind of note once.
  // #photoNotes is a polite live region, so it is only touched when its text changes.
  function renderPhotoNotes() {
    const notes = [];
    photos.forEach((photo) => {
      const issue = PHOTO_ISSUES[photo.issue];
      if (!issue) return;
      if (notes.indexOf(issue.note) === -1) notes.push(issue.note);
      const thumb = dom.photoStrip.querySelector('[data-photo="' + photo.id + '"]');
      if (!thumb || thumb.classList.contains('has-issue')) return;
      thumb.classList.add('has-issue');
      // Read with its photo, but not announced by the strip's own live region: the note below already is.
      thumb.append(el('figcaption', { class: 'sample-tag issue-tag', 'aria-live': 'off' }, [issue.tag]));
    });
    const box = dom.photoNotes;
    if (!box || Array.prototype.map.call(box.children, (p) => p.textContent).join('\n') === notes.join('\n')) return;
    box.textContent = '';
    notes.forEach((note) => box.append(el('p', null, [note])));
  }

  function wireCapture() {
    [['cameraInput', 'camera'], ['libraryInput', 'library'], ['filesInput', 'files']].forEach((pair) => {
      const input = dom[pair[0]];
      if (!input) return;
      // The zones are <label>s for these inputs, so the browser opens the picker by itself. This only stops it
      // opening when there is no room left.
      input.addEventListener('click', (e) => {
        if (photos.length + pendingAdds >= MAX_PHOTOS) {
          e.preventDefault();
          toast('You already have ' + MAX_PHOTOS + ' photos. Remove one to add another.');
        }
      });
      input.addEventListener('change', () => {
        const files = Array.prototype.slice.call(input.files || []);
        input.value = '';                       // so the same file can be chosen again
        queueFiles(files, pair[1]);
      });
    });

    const hasFiles = (e) => !!e.dataTransfer && Array.prototype.slice.call(e.dataTransfer.types || []).indexOf('Files') !== -1;
    const overStep1 = (e) => ui.step === 1 && !ui.picksOpen && dom.step1 && dom.step1.contains(e.target);
    const setDragging = (on) => { if (dom.captureArea) dom.captureArea.classList.toggle('is-dragover', on); };

    document.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();                       // without this the browser would leave the app to open the file
      const ok = overStep1(e);
      try { e.dataTransfer.dropEffect = ok ? 'copy' : 'none'; } catch (err) { /* read-only in some browsers */ }
      setDragging(ok);
    });
    document.addEventListener('dragleave', (e) => {
      if (!e.relatedTarget || !dom.step1 || !dom.step1.contains(e.relatedTarget)) setDragging(false);
    });
    document.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      if (overStep1(e)) queueFiles(e.dataTransfer.files, 'library');
    });

    document.addEventListener('paste', (e) => {
      if (ui.step !== 1 || ui.picksOpen || !e.clipboardData) return;
      let files = Array.prototype.slice.call(e.clipboardData.files || []);
      if (!files.length && e.clipboardData.items) {
        files = Array.prototype.slice.call(e.clipboardData.items)
          .filter((item) => item.kind === 'file')
          .map((item) => item.getAsFile())
          .filter(Boolean);
      }
      const images = files.filter(looksLikeImage);
      if (!images.length) return;
      e.preventDefault();
      queueFiles(images, 'library');
    });

    if (dom.sampleBtn) dom.sampleBtn.addEventListener('click', addSample);
  }

  /* ------------------------------------------------------------------ the camera can close the page */

  // Phones short of memory drop the tab while the camera app is open, and it then reloads with no photo. A note that the
  // camera was opened is cleared by any sign that the page lived on; finding it at start means it did not.
  const CAMERA_KEY = 'corkboard_camera';
  const CAMERA_TTL = 10 * 60 * 1000;
  let cameraNote = null;

  function watchCamera() {
    const input = dom.cameraInput;
    if (!input) return;
    const alive = () => dropStore('sessionStorage', CAMERA_KEY);
    input.addEventListener('click', (e) => {          // after the listener that stops a fourth photo
      if (e.defaultPrevented) return;
      persist();                                      // the dish and preferences, in case this page goes
      writeStore('sessionStorage', CAMERA_KEY, String(Date.now()));
    });
    input.addEventListener('change', alive);
    input.addEventListener('cancel', alive);
    ['focus', 'pageshow', 'pagehide'].forEach((type) => window.addEventListener(type, alive));
    ['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, alive, true));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) alive(); });
  }

  // True once, when this start follows a page that went while the camera was open.
  function cameraClosedPage() {
    const opened = Number(readStore('sessionStorage', CAMERA_KEY));
    dropStore('sessionStorage', CAMERA_KEY);
    return opened > 0 && Date.now() - opened >= 0 && Date.now() - opened < CAMERA_TTL;
  }

  function showCameraNote() {
    if (!dom.captureArea) return;
    cameraNote = el('div', { class: 'notice notice-warn camera-note', role: 'status' }, []);
    dom.captureArea.before(cameraNote);
    const note = cameraNote;                          // filled a moment later so that screen readers announce it
    setTimeout(() => {
      note.textContent = 'The page closed while the camera was open, so that photo was lost. Some phones do this when '
        + 'they are short of memory. Take the picture with your phone\u2019s own camera app, then tap Choose photos.';
    }, 100);
  }

  function dropCameraNote() {
    if (cameraNote) cameraNote.remove();
    cameraNote = null;
  }

  /* ------------------------------------------------------------------ sample list */

  // Entirely invented wines and producers. Prices are scaled into the device's likely currency.
  const SAMPLE_WINES = [
    ['Sparkling', 'Crémant Brut, Domaine de la Licorne Endormie', 'NV', 'Loire, France', 48, 11],
    ['Sparkling', 'Prosecco Extra Dry, Cantina del Gatto Volante', 'NV', 'Veneto, Italy', 38, 9],
    ['White', 'Sauvignon Blanc, Kite & Lantern Cellars', '2023', 'Marlborough, New Zealand', 36, 9],
    ['White', 'Albariño, Bodegas El Dragón Tímido', '2022', 'Rías Baixas, Spain', 42, 0],
    ['White', 'Riesling Kabinett, Weingut Mondschaf', '2022', 'Mosel, Germany', 44, 0],
    ['White', 'Chardonnay, Wobbly Ladder Vineyards', '2021', 'Sonoma Coast, USA', 58, 0],
    ['White', 'Chablis, Domaine du Petit Nuage', '2021', 'Burgundy, France', 62, 0],
    ['Red', 'Malbec, Finca Nube de Algodón', '2021', 'Mendoza, Argentina', 40, 9.5],
    ['Red', 'Chianti Classico, Fattoria del Riccio Curioso', '2020', 'Tuscany, Italy', 44, 0],
    ['Red', 'Rioja Reserva, Bodegas El Búho Dormilón', '2017', 'Rioja, Spain', 46, 11],
    ['Red', 'Pinot Noir, Three-Legged Heron Estate', '2021', 'Central Otago, New Zealand', 64, 0],
    ['Red', 'Châteauneuf-du-Pape, Château de Nulle-Part', '2018', 'Rhône, France', 85, 0]
  ];

  function samplePrice(base, cur, isGlass) {
    if (!base) return '';
    const unit = cur.round === 1 && isGlass ? 0.5 : cur.round;
    return formatMoney(Math.round((base * cur.factor) / unit) * unit, cur);
  }

  function drawSampleList() {
    const W = 1200, H = 1600, LEFT = 110, RIGHT = W - 110;
    const serif = 'Georgia, "Times New Roman", Times, serif';
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d');
    if (!g) return null;

    g.fillStyle = '#f7f1e3'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#b3965a'; g.lineWidth = 3; g.strokeRect(40, 40, W - 80, H - 80);
    g.lineWidth = 1; g.strokeRect(54, 54, W - 108, H - 108);

    g.textBaseline = 'alphabetic';
    g.textAlign = 'center';
    g.fillStyle = '#2a1620';
    g.font = '600 58px ' + serif;
    g.fillText('Corkboard Sample Wine List', W / 2, 150);
    g.fillStyle = '#7a6470';
    g.font = 'italic 27px ' + serif;
    g.fillText('A made-up list for trying the app. Every wine and producer here is fictional.', W / 2, 198);

    let y = 236, section = '';
    SAMPLE_WINES.forEach((row) => {
      if (row[0] !== section) {
        section = row[0];
        y += 58;
        g.textAlign = 'left';
        g.fillStyle = '#8b2635';
        g.font = '600 32px ' + serif;
        g.fillText(section.toUpperCase(), LEFT, y);
        g.textAlign = 'right';
        g.fillStyle = '#7a6470';
        g.font = '22px ' + serif;
        g.fillText('bottle', RIGHT, y);
        g.strokeStyle = '#b3965a'; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(LEFT, y + 14); g.lineTo(RIGHT, y + 14); g.stroke();
        y += 16;
      }
      y += 46;
      const bottle = samplePrice(row[4], money, false);
      const glass = samplePrice(row[5], money, true);
      g.textAlign = 'right';
      g.fillStyle = '#2a1620';
      g.font = '600 31px ' + serif;
      g.fillText(bottle, RIGHT, y);
      const room = RIGHT - LEFT - g.measureText(bottle).width - 40;
      g.textAlign = 'left';
      let size = 31;
      g.font = '600 ' + size + 'px ' + serif;
      while (size > 20 && g.measureText(row[1]).width > room) { size--; g.font = '600 ' + size + 'px ' + serif; }
      g.fillText(row[1], LEFT, y);
      y += 34;
      g.fillStyle = '#6b5560';
      g.font = '24px ' + serif;
      g.fillText(row[2] + '  \u00b7  ' + row[3], LEFT, y);
      if (glass) {
        g.textAlign = 'right';
        g.fillText('glass ' + glass, RIGHT, y);
      }
      y += 6;
    });

    g.textAlign = 'center';
    g.fillStyle = '#7a6470';
    g.font = 'italic 22px ' + serif;
    g.fillText('Sample only. Not a real restaurant, and none of these wines exist.', W / 2, H - 78);
    return canvas;
  }

  function addSample() {
    if (photos.some((p) => p.sample)) { toast('The sample list is already added.'); return; }
    if (photos.length + pendingAdds >= MAX_PHOTOS) { toast('You already have ' + MAX_PHOTOS + ' photos. Remove one to add another.'); return; }
    pendingAdds++;
    syncNextButton();
    addChain = addChain.then(() => new Promise((resolve) => {
      const fail = () => { toast("Couldn't draw the sample list on this device."); resolve(); };
      try {
        const canvas = drawSampleList();
        const blob = canvas && canvasBlob(canvas, 'image/png');
        if (!blob) { fail(); return; }
        if (photos.length >= MAX_PHOTOS) { toast('Only ' + MAX_PHOTOS + ' photos fit. Remove one to add another.'); resolve(); return; }
        photos.push({ id: ++photoSeq, blob: blob, url: URL.createObjectURL(blob), sample: true });
        resolve(true);
      } catch (err) { fail(); }
    })).then((added) => {
      pendingAdds = Math.max(0, pendingAdds - 1);
      if (added) photosChanged(); else syncNextButton();
    }).catch(() => {});
  }

  /* ------------------------------------------------------------------ steps */

  function setShown(node, show) {
    if (!node) return;
    node.hidden = !show;
    node.style.display = show ? '' : 'none';     // the shell hides steps 2 and 3 with an inline style
  }

  function syncChrome() {
    const shown = ui.picksOpen ? 3 : ui.step;
    for (let n = 1; n <= 3; n++) setShown($('step' + n), n === shown);
    stepDots.forEach((dot) => {
      const s = Number(dot.dataset.step);
      const active = !ui.picksOpen && s === ui.step;
      dot.classList.toggle('active', active);
      dot.classList.toggle('done', s < ui.step);
      if (active) dot.setAttribute('aria-current', 'step'); else dot.removeAttribute('aria-current');
    });
    if (dom.picksLink) {
      if (ui.picksOpen) dom.picksLink.setAttribute('aria-current', 'true'); else dom.picksLink.removeAttribute('aria-current');
    }
    syncHistory();
  }

  function focusNode(node) {
    if (!node) return;
    if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    try { node.focus({ preventScroll: true }); } catch (err) { try { node.focus(); } catch (err2) { /* not focusable */ } }
  }

  // Moves keyboard and screen-reader focus to the heading of whatever is now showing.
  function focusStep() {
    const shown = ui.picksOpen ? 3 : ui.step;
    let target = null;
    if (shown === 1) target = $('step1Title');
    else if (shown === 2) target = $('step2Title');
    else target = dom.results.querySelector('h2, .loading-text, .error-box');
    focusNode(target);
    try { window.scrollTo(0, 0); } catch (err) { /* nothing to scroll */ }
  }

  const hasList = () => photos.length > 0 || !!(read && read.status === 'done');

  function goToStep(n, opts) {
    if (n !== 3) { cancelRun(); lastError = null; }   // leaving the loading screen stops the pairing request
    ui.step = n;
    ui.picksOpen = false;
    syncChrome();
    if (n === 2) renderReadStatus();
    if (n === 3) renderStep3();
    if (!opts || opts.focus !== false) focusStep();
    persist();
  }

  function onStepClick(n) {
    if (n === 1) { goToStep(1); return; }
    if (pendingAdds) { toast('Still adding your photo. Try again in a moment.'); return; }
    if (!hasList()) {
      toast('Add a photo of the wine list first.');
      if (ui.step !== 1 || ui.picksOpen) goToStep(1);
      return;
    }
    if (n === 2) {
      const cameFromPhotos = ui.step === 1 && !ui.picksOpen;
      if (cameFromPhotos) startRead();
      goToStep(2);
      return;
    }
    if (run || (results && results.key === inputKey(results.readId, currentInputs()))) { goToStep(3); return; }
    runPairing();
  }

  function openPicks() {
    ui.picksOpen = true;
    syncChrome();
    renderStep3();
    focusStep();
    persist();
  }

  function closePicks() {
    let back = ui.step;
    if (back === 3 && !run && !lastError && !results) back = hasList() ? 2 : 1;
    if (back === 2 && !hasList()) back = 1;
    goToStep(back);
  }

  /* ------------------------------------------------------------------ the Back button (public website and installed app) */

  // History mirrors the way back: scan, meal, results, with My picks on top of whichever it was opened from. Each entry
  // carries { cork: depth, screen }. Every change of screen goes through syncChrome(), which calls syncHistory().
  let historyOn = false;
  let historyMoving = 0;          // set while our own history.go() is on its way

  function syncHistory() {
    if (!historyOn || historyMoving) return;
    const path = [1];
    for (let n = 2; n <= ui.step; n++) path.push(n);
    if (ui.picksOpen) path.push('picks');
    const want = path.length - 1;
    const entry = (i) => ({ cork: i, screen: path[i] });
    try {
      let at = history.state && typeof history.state.cork === 'number' ? history.state.cork : -1;
      if (at < 0) { history.replaceState(entry(0), ''); at = 0; }
      if (at > want) {                       // an in-page way back: drop the entries, never add one
        historyMoving = setTimeout(() => { historyMoving = 0; syncHistory(); }, 1000);
        history.go(want - at);
        return;
      }
      history.replaceState(entry(at), '');
      for (let i = at + 1; i <= want; i++) history.pushState(entry(i), '');
    } catch (err) { historyOn = false; }     // history is not available in this view
  }

  function onPopState(e) {
    if (historyMoving) { clearTimeout(historyMoving); historyMoving = 0; syncHistory(); return; }
    const to = e.state;
    if (!to || typeof to.cork !== 'number') return;
    if (isWaiterOpen()) { closeWaiter(); syncHistory(); return; }      // Back puts the waiter's card away, nothing else
    showScreen(to.screen);
  }

  function showScreen(screen) {
    if (screen === 'picks') { openPicks(); return; }
    // Leaving the loading screen does what its Stop button does.
    if (!ui.picksOpen && run) { cancelRun(); if (read && read.status === 'busy') dropRead(); }
    let n = screen === 3 || screen === 2 ? screen : 1;
    if (n === 3 && !(run || lastError || results)) n = 2;
    if (n === 2 && !hasList()) n = 1;
    goToStep(n);
  }

  // Run once, before the first syncChrome(). After a reload the current entry is still there: never show a screen
  // further in than it says, so a reload adds no entries.
  function startHistory() {
    if (!STANDALONE) return;
    const at = history.state;
    if (at && typeof at.cork === 'number') {
      ui.picksOpen = at.screen === 'picks';
      if (!ui.picksOpen) ui.step = Math.min(ui.step, Number(at.screen) || 1);
    }
    historyOn = true;
    window.addEventListener('popstate', onPopState);
  }

  /* ------------------------------------------------------------------ locking the phone mid-request */

  // A request often dies while the phone is locked or another app is in front. When one fails for lack of a connection
  // ('failed' and worth retrying) and the page was hidden at any time while it ran, it is made once more on return.
  const RETURN_SETTLE_MS = 1000;            // the radio needs a moment after unlocking

  function retryAfterHidden(request, signal) {
    let wasHidden = document.hidden;
    const watch = () => { if (document.hidden) wasHidden = true; };
    document.addEventListener('visibilitychange', watch);
    const done = () => document.removeEventListener('visibilitychange', watch);
    const attempt = () => new Promise((resolve) => resolve(request()));
    return attempt().catch((err) => {
      done();
      if (!wasHidden || signal.aborted || !err || err.code !== 'failed' || !err.retryable) throw err;
      return backInView(signal).then(attempt);
    }).finally(done);
  }

  // Resolves shortly after the page is visible; rejects as cancelled if Stop is tapped first.
  function backInView(signal) {
    return new Promise((resolve, reject) => {
      let timer = 0;
      const end = (fn, value) => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', look);
        signal.removeEventListener('abort', stop);
        fn(value);
      };
      const stop = () => end(reject, appError('cancelled', 'Stopped.', false));
      const look = () => {
        clearTimeout(timer);
        if (!document.hidden) timer = setTimeout(() => end(resolve), RETURN_SETTLE_MS);
      };
      if (signal.aborted) { stop(); return; }
      signal.addEventListener('abort', stop);
      document.addEventListener('visibilitychange', look);
      look();
    });
  }

  /* ------------------------------------------------------------------ reading the list (background) */

  function cleanWines(list) {
    return (Array.isArray(list) ? list : [])
      .filter((w) => w && typeof w === 'object')
      .map((w) => ({
        name: str(w.name, 300), vintage: str(w.vintage, 30), region: str(w.region, 150),
        price: str(w.price, 60), glassPrice: str(w.glassPrice, 60), section: str(w.section, 100)
      }))
      .filter((w) => w.name)
      .slice(0, 500);
  }

  function dropRead() {
    stopSwaps();
    const job = read;
    read = null;
    results = null;
    if (job && job.status === 'busy' && job.ctl) job.ctl.abort();
  }

  // Starts CorkAI.extractWines for the current photos unless a read is already running or finished.
  // Only ever called from a tap (Next, the stepper, Find my pairing, Try again).
  function startRead() {
    if (read && (read.status !== 'error' || !read.error.retryable)) return read;   // running, done, or not worth retrying
    if (!photos.length) return read;
    const ai = window.CorkAI;
    const ctl = new AbortController();
    const photoCount = photos.length;
    const job = { id: newId('r'), status: 'busy', ctl: ctl, stage: 'reading', winesSoFar: 0,
      wines: [], truncated: false, pagesRead: 0, error: null, promise: null };
    read = job;
    results = null;
    const onProgress = (p) => {
      if (read !== job || job.status !== 'busy' || !p) return;
      if (p.stage === 'preparing' || p.stage === 'reading') job.stage = p.stage;
      if (typeof p.winesSoFar === 'number' && p.winesSoFar >= 0) job.winesSoFar = Math.floor(p.winesSoFar);
      paintReadProgress();
    };
    job.promise = Promise.resolve()
      .then(() => {
        if (!ai || typeof ai.extractWines !== 'function') throw missingAI();
        const blobs = photos.map((p) => p.blob);
        return retryAfterHidden(() => ai.extractWines(blobs, { currencyHint: money.hint, signal: ctl.signal, onProgress: onProgress }), ctl.signal);
      })
      .then((res) => {
        const wines = cleanWines(res && res.wines);
        if (!wines.length) {
          throw appError('no_wine_list', "We couldn't find any wines in that photo. Try a closer, well-lit shot.", true);
        }
        job.status = 'done';
        job.wines = wines;
        job.readAt = Date.now();
        job.truncated = !!(res && res.truncated);
        job.pagesRead = Number(res && res.pagesRead) > 0 ? Math.floor(Number(res.pagesRead)) : photoCount;
      })
      .catch((err) => {
        job.status = 'error';
        job.error = normaliseError(err);
      })
      .then(() => {
        if (read === job) {
          if (job.status === 'error' && job.error.code === 'cancelled') read = null;   // stopped: back to a quiet state
          renderReadStatus();
          persist();
        }
        return job;
      });
    renderReadStatus();
    return job;
  }

  function readingText(job) {
    if (job.stage === 'preparing' && !job.winesSoFar) return 'Getting your photos ready...';
    return 'Reading the list...' + (job.winesSoFar ? ' ' + plural(job.winesSoFar, 'wine') + ' so far' : '');
  }

  function renderReadStatus() {
    const box = dom.readStatus;
    if (!box) return;
    box.classList.remove('is-busy', 'is-done', 'is-error');
    box.textContent = '';
    if (!read) { box.hidden = true; return; }
    const text = el('span', { class: 'read-text' }, []);
    box.append(text);
    if (read.status === 'busy') {
      box.classList.add('is-busy');
      text.textContent = readingText(read);
    } else if (read.status === 'done') {
      box.classList.add('is-done');
      text.textContent = plural(read.wines.length, 'wine') + ' read';
    } else {
      box.classList.add('is-error');
      text.textContent = read.error.message;
      if (read.error.retryable && photos.length) {
        box.append(button('link-btn', 'Try again', () => { startRead(); }));
      }
    }
    box.hidden = false;
  }

  function paintReadProgress() {
    if (!read || read.status !== 'busy') return;
    const text = dom.readStatus && dom.readStatus.querySelector('.read-text');
    if (text) text.textContent = readingText(read);
    paintLoadingText();
  }

  /* ------------------------------------------------------------------ pairing */

  function currentInputs() {
    const prefs = Array.prototype.slice.call(dom.prefChips.querySelectorAll('[data-val]'))
      .map((chip) => chip.dataset.val)
      .filter((val) => form.prefs.has(val));
    return { dish: str(dom.dish.value, 300), prefs: prefs, budget: form.budget, verbosity: form.verbosity };
  }

  const inputKey = (readId, inp) => JSON.stringify([readId, inp.dish, inp.prefs, inp.budget, inp.verbosity]);

  function cleanRecs(list) {
    return (Array.isArray(list) ? list : [])
      .filter((r) => r && typeof r === 'object')
      .map((r) => ({
        wine: str(r.wine, 300), vintage: str(r.vintage, 30), price: str(r.price, 60), glassPrice: str(r.glassPrice, 60),
        profile: str(r.profile, 40), reason: str(r.reason, 1200), serve: str(r.serve, 300),
        say: str(r.say, 120), replaces: str(r.replaces, 300)
      }))
      .filter((r) => r.wine)
      .slice(0, 3);
  }

  function cancelRun() {
    const job = run;
    run = null;
    if (job && job.ctl) job.ctl.abort();
  }

  // The Stop button: abandon the pairing and whatever request is in flight, then go back to the meal step.
  function stopRun() {
    cancelRun();
    if (read && read.status === 'busy') dropRead();
    goToStep(2);
  }

  function loadingText() {
    if (run && run.phase === 'pairing') return 'Weighing pairings for your dish...';
    if (read && read.status === 'busy') {
      if (read.stage === 'preparing' && !read.winesSoFar) return 'Getting your photos ready...';
      return 'Reading every wine off the list...' + (read.winesSoFar ? ' ' + plural(read.winesSoFar, 'wine') + ' so far' : '');
    }
    return 'Reading every wine off the list...';
  }

  function paintLoadingText() {
    if (!run) return;
    const p = dom.results.querySelector('.loading-text');
    if (!p) return;
    const text = loadingText();
    if (p.textContent !== text) p.textContent = text;
  }

  function showOutcome() {
    persist();
    if (ui.picksOpen) {
      toast(results ? 'Your pairing is ready.' : 'The pairing hit a problem.', { label: 'Show', run: () => goToStep(3) });
    } else if (ui.step === 3) {
      renderStep3();
      focusStep();
    }
  }

  // "Find my pairing": wait for (or reuse) the list we read, then ask for recommendations. One request per tap.
  function runPairing() {
    return pairingFlow().catch((err) => {
      run = null;
      const e = normaliseError(err);
      lastError = { message: e.message, retryable: true, backTo: 2 };
      showOutcome();
    });
  }

  async function pairingFlow() {
    cancelRun();
    lastError = null;
    if (!hasList()) {
      toast('Add a photo of the wine list first.');
      goToStep(1);
      return;
    }
    // A list that failed to read in a way worth retrying is read again by this tap; other failures are shown as they are.
    startRead();
    const list = read;
    const job = { phase: 'reading', ctl: null };
    run = job;
    goToStep(3);

    if (list.status === 'busy') await list.promise;
    if (run !== job) return;                                  // stopped, or the viewer moved on
    if (read !== list) { run = null; goToStep(2); return; }   // the photos changed underneath us
    if (list.status !== 'done') {
      run = null;
      const code = list.error.code;
      lastError = { message: list.error.message, retryable: list.error.retryable && photos.length > 0,
        backTo: (code === 'no_wine_list' || code === 'image_rejected') && photos.length ? 1 : 2 };
      showOutcome();
      return;
    }

    const inputs = currentInputs();
    const ctl = new AbortController();                        // a fresh controller for every request
    job.phase = 'pairing';
    job.ctl = ctl;
    paintLoadingText();

    let res;
    try {
      const ai = window.CorkAI;
      if (!ai || typeof ai.recommend !== 'function') throw missingAI();
      stopSwaps();
      const request = requestFor(list, inputs, list.ranOut);
      const onProgress = () => { if (run === job) paintLoadingText(); };
      res = await retryAfterHidden(() => ai.recommend(request, { signal: ctl.signal, onProgress: onProgress }), ctl.signal);
    } catch (err) {
      if (run !== job) return;
      run = null;
      const e = normaliseError(err);
      if (e.code === 'cancelled') { goToStep(2); return; }
      lastError = { message: e.message, retryable: e.retryable, backTo: 2 };
      showOutcome();
      return;
    }
    if (run !== job) return;
    run = null;
    const recs = cleanRecs(res && res.recommendations).filter((r) => !isOut(list, r.wine, r.vintage));
    if (!recs.length) {
      lastError = { message: 'Nothing on this list fitted that dish. Change the dish or loosen a preference, then try again.', retryable: true, backTo: 2 };
    } else {
      results = { key: inputKey(list.id, inputs), readId: list.id, dish: inputs.dish, recommendations: recs, note: str(res && res.note, 600) };
    }
    showOutcome();
  }

  /* ------------------------------------------------------------------ step 3 views */

  function renderStep3() {
    dom.results.textContent = '';
    if (ui.picksOpen) renderPicks();
    else if (run) renderLoading();
    else if (lastError) renderError();
    else if (results && read && read.status === 'done') renderResults();
  }

  function renderLoading() {
    const holder = document.createElement('template');
    holder.innerHTML = POUR_ANIM;                 // fixed markup defined at the top of this file
    const anim = holder.content.firstElementChild;
    anim.setAttribute('aria-hidden', 'true');
    dom.results.append(el('div', { class: 'loading' }, [
      anim,
      el('p', { class: 'loading-text' }, [loadingText()]),
      button('stop-btn', 'Stop', stopRun)
    ]));
  }

  function renderError() {
    const err = lastError;
    dom.results.append(el('div', { class: 'error-box', role: 'alert' }, [el('p', null, [err.message])]));
    if (err.retryable) dom.results.append(button('btn-primary', 'Try again', () => { runPairing(); }));
    dom.results.append(button('btn-ghost', 'Back', () => goToStep(err.backTo === 1 || !hasList() ? 1 : 2)));
  }

  function badgeClass(profile) {
    if (profile === 'Safe Bet') return 'safe';
    if (profile === 'Adventurous Pick') return 'adventurous';
    return 'value';
  }

  function regionFor(rec) {
    const hit = wineFor(rec);
    return hit ? hit.region : '';
  }

  const nameWithVintage = (wine, vintage) => (vintage && wine.indexOf(vintage) === -1 ? wine + ' ' + vintage : wine);

  function renderResults() {
    const box = dom.results;
    const list = read;
    box.append(el('h2', null, ["Tonight's pours"]));
    box.append(el('p', { class: 'list-meta' }, [
      plural(list.wines.length, 'wine') + ' read' + (list.pagesRead ? ' from ' + plural(list.pagesRead, 'photo') : '')
    ]));
    if (list.truncated) {
      box.append(el('p', { class: 'notice notice-warn' }, [
        'This list was too long to read in one go, so some wines may be missing. Scan one page at a time to cover the rest.'
      ]));
    }
    if (results.note) box.append(el('p', { class: 'notice' }, [results.note]));

    results.recommendations.forEach((rec) => { box.append(resultCard(rec)); });

    const shown = results;
    if (shown.recommendations.length > 1) {
      box.append(button('btn-ghost', 'Share these picks', () => shareText(
        [shown.dish ? 'Wine picks with ' + oneLine(shown.dish) + ':' : 'Wine picks from tonight\'s list:']
          .concat(shown.recommendations.filter((r) => !isOut(list, r.wine, r.vintage)).map(recLine)).join('\n'), 'Picks copied.')));
    }

    box.append(el('details', { class: 'list-details' }, [
      el('summary', null, ['See all ' + plural(list.wines.length, 'wine') + ' we read']),
      el('div', { class: 'list-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Wines read from the list' }, [
        el('table', { class: 'list-table' }, [
          el('thead', null, [el('tr', null, ['Wine', 'Vintage', 'Bottle', 'Glass'].map((t) => el('th', { scope: 'col' }, [t])))]),
          el('tbody', null, list.wines.map((w) => wineRow(list, w)))
        ])
      ])
    ]));

    if (TIP_URL) {
      box.append(el('div', { class: 'coffee-card' }, [
        el('p', null, ['Found a bottle you love? Corkboard is free to use, and a coffee helps keep it that way.']),
        el('a', { class: 'coffee-btn', href: TIP_URL, target: '_blank', rel: 'noopener' }, ['Buy me a coffee'])
      ]));
    }
    box.append(button('btn-primary', 'Try a different dish', () => goToStep(2)));
    box.append(button('btn-ghost', 'Scan a different list', scanDifferentList));
  }

  /* ---- one result card ---- */

  function sayLine(text) {
    return text ? el('p', { class: 'say' }, ['Say ' + text]) : null;
  }

  function resultCard(rec) {
    const list = read;
    const state = swaps.get(rec);
    const badge = el('div', { class: 'badge ' + badgeClass(rec.profile) }, [rec.profile || 'Pick']);
    let card;
    if (state && state.status === 'wait') {
      card = el('article', { class: 'result-card is-swapping' }, [
        badge,
        el('p', { class: 'swap-wait', role: 'status' }, ['Finding another ' + roleOf(rec) + '...']),
        el('p', { class: 'wine-meta' }, ['Instead of ' + rec.wine]),
        el('div', { class: 'card-quiet' }, [button('link-btn', 'Stop', () => stopSwap(rec))])
      ]);
      card._rec = rec;
      return card;
    }

    const gone = isOut(list, rec.wine, rec.vintage);
    const meta = [rec.vintage, regionFor(rec)].filter(Boolean).join(' \u00b7 ');
    const price = el('p', { class: 'price' }, []);
    if (rec.price) {
      price.append(rec.price);
      if (rec.glassPrice) price.append(' ', el('span', { class: 'glass-price' }, [rec.glassPrice + ' by the glass']));
    } else if (rec.glassPrice) {
      price.append(rec.glassPrice + ' by the glass');
    } else {
      price.classList.add('is-missing');
      price.append('Price not listed');
    }

    let note = null;
    if (gone) {
      note = 'Marked as run out.' + (state && state.message ? ' ' + state.message : '');
    } else if (rec.replaces && (list.ranOut || []).some((w) => w.wine === rec.replaces)) {      // not once it is back
      note = 'Replaces ' + rec.replaces + ', which has run out.';
    }

    let actions;
    if (gone) {
      actions = [
        state && state.status === 'none' ? null : button('btn-waiter', 'Find another', () => startSwap(rec)),
        button('icon-btn', 'It is still available', () => putBack(rec.wine, rec.vintage))
      ];
    } else {
      const save = button('btn-save', 'Remember this pick', () => toggleSave(rec));
      save._rec = rec;
      syncSaveButton(save);
      actions = [button('btn-waiter', 'Show the waiter', () => openWaiter(waiterFromRec(rec), card.querySelector('.btn-waiter'))), save];
    }

    const dishNow = results.dish;
    card = el('article', { class: 'result-card' + (gone ? ' is-out' : '') }, [
      badge,
      note ? el('p', { class: 'swap-note' }, [note]) : null,
      el('div', { class: 'pick-head' }, [
        el('h3', null, [rec.wine]),
        gone ? null : shareButton(rec.wine, () => shareText(withDish(dishNow, recLine(rec)), 'Pick copied.'))
      ]),
      sayLine(rec.say),
      meta ? el('p', { class: 'wine-meta' }, [meta]) : null,
      price,
      el('p', { class: 'reason' }, [rec.reason]),
      rec.serve ? el('p', { class: 'serve-tip' }, [rec.serve]) : null,
      el('div', { class: 'result-actions' }, actions),
      el('div', { class: 'card-quiet' }, [
        gone ? null : button('link-btn', "They've run out of it", () => startSwap(rec)),
        button('link-btn icon-btn', 'Copy name', () => copyText(nameWithVintage(rec.wine, rec.vintage)))
      ])
    ]);
    card._rec = rec;
    return card;
  }

  /* ------------------------------------------------------------------ "They've run out of it" */

  const swaps = new Map();         // recommendation -> { status: 'wait'|'error'|'none', message, ctl }
  let swapQueue = Promise.resolve();   // one replacement request at a time, so two cards cannot be given the same wine

  const wineKey = (wine, vintage) => str(wine).toLowerCase() + '|' + str(vintage).toLowerCase();

  function cleanOut(list) {
    return (Array.isArray(list) ? list : [])
      .map((w) => ({ wine: str(w && w.wine, 300), vintage: str(w && w.vintage, 30) }))
      .filter((w) => w.wine)
      .slice(0, 200);
  }

  const isOut = (list, wine, vintage) => !!(list && list.ranOut) && list.ranOut.some((w) => wineKey(w.wine, w.vintage) === wineKey(wine, vintage));
  const roleOf = (rec) => (['Safe Bet', 'Adventurous Pick', 'Best Value'].indexOf(rec.profile) === -1 ? 'Safe Bet' : rec.profile);

  function requestFor(list, inputs, avoid) {
    const input = {
      wines: list.wines.map((w) => Object.assign({}, w)),
      meal: inputs.dish,                        // '' when the dish box is empty: the AI layer handles "no dish"
      prefs: inputs.prefs,
      budget: budgetPhrase(inputs.budget, money),
      verbosity: inputs.verbosity,
      currencyHint: money.hint
    };
    if (avoid && avoid.length) input.avoid = avoid.map((w) => ({ wine: w.wine, vintage: w.vintage }));
    return input;
  }

  // The inputs the picks on screen were made with. They are inside results.key, so older saved sessions have them too.
  function inputsOf(shown) {
    try {
      const k = JSON.parse(shown.key);
      if (Array.isArray(k) && k.length === 5 && Array.isArray(k[2])) {
        return { dish: str(k[1], 300), prefs: k[2].map((v) => str(v, 60)), budget: str(k[3], 10), verbosity: k[4] === 'brief' ? 'brief' : 'full' };
      }
    } catch (err) { /* not a key this version wrote */ }
    return Object.assign(currentInputs(), { dish: shown.dish });
  }

  function redrawPick(rec, next, takeFocus) {
    const card = Array.prototype.find.call(dom.results.querySelectorAll('article.result-card'), (c) => c._rec === rec);
    if (!card || ui.picksOpen || run || lastError || !results) return;
    const active = document.activeElement;
    const had = card.contains(active) || (takeFocus && (!active || active === document.body));
    const fresh = resultCard(next || rec);
    card.replaceWith(fresh);
    if (had) focusNode(fresh.querySelector('.swap-wait, h3'));
  }

  function paintWineRows() {
    const body = dom.results.querySelector('.list-table tbody');
    if (!body || !read) return;
    body.textContent = '';
    read.wines.forEach((w) => body.append(wineRow(read, w)));
  }

  function wineRow(list, w) {
    const out = isOut(list, w.name, w.vintage);
    const name = out ? el('td', null, [
      el('s', null, [w.name]), ' ',
      button('link-btn out-undo', 'Undo run out', () => {
        putBack(w.name, w.vintage);
        focusNode(dom.results.querySelector('.list-details summary'));
      }, { 'aria-label': 'Undo run out: ' + nameWithVintage(w.name, w.vintage) })
    ]) : el('td', null, [w.name]);
    return el('tr', { class: out ? 'is-out' : null }, [name, el('td', null, [w.vintage]), el('td', null, [w.price]), el('td', null, [w.glassPrice])]);
  }

  function putBack(wine, vintage) {
    if (!read || !read.ranOut) return;
    const key = wineKey(wine, vintage);
    read.ranOut = read.ranOut.filter((w) => wineKey(w.wine, w.vintage) !== key);
    ((results && results.recommendations) || []).forEach((rec) => {
      if (rec.replaces === wine) redrawPick(rec);              // its "Replaces" line goes
      if (wineKey(rec.wine, rec.vintage) !== key) return;
      const state = swaps.get(rec);
      if (state && state.ctl) state.ctl.abort();
      swaps.delete(rec);
      redrawPick(rec);
    });
    paintWineRows();
    persist();
  }

  // Another tab marked a wine on this same list as run out, or put one back: follow it, so that neither tab forgets.
  function takeRunOuts(text) {
    let other = null;
    try { other = JSON.parse(text || 'null'); } catch (err) { /* not something this app wrote */ }
    if (!other || !other.read || !read || read.status !== 'done' || Number(other.read.readAt) !== read.readAt) return;
    const theirs = cleanOut(other.read.ranOut);
    if (JSON.stringify(theirs) === JSON.stringify(cleanOut(read.ranOut))) return;
    read.ranOut = theirs;
    ((results && results.recommendations) || []).forEach((rec) => redrawPick(rec));
    paintWineRows();
  }

  function stopSwap(rec) {
    const state = swaps.get(rec);
    if (state && state.ctl) state.ctl.abort();
    swaps.delete(rec);
    redrawPick(rec);
  }

  function stopSwaps() {
    swaps.forEach((state) => { if (state.ctl) state.ctl.abort(); });
    swaps.clear();
  }

  function startSwap(rec) {
    const list = read, shown = results;
    if (!list || !shown) return;
    const old = swaps.get(rec);
    if (old && old.status === 'wait') return;
    if (!isOut(list, rec.wine, rec.vintage)) list.ranOut = (list.ranOut || []).concat([{ wine: rec.wine, vintage: rec.vintage }]);
    const state = { status: 'wait', message: '', ctl: new AbortController() };
    swaps.set(rec, state);
    redrawPick(rec, rec, true);
    paintWineRows();
    persist();                                  // a reload from here on still knows the wine has gone
    swapQueue = swapQueue.then(() => swapPick(list, shown, rec, state)).catch(() => {});
  }

  async function swapPick(list, shown, rec, state) {
    const stale = () => swaps.get(rec) !== state || results !== shown || read !== list;
    if (stale()) return;
    const at = shown.recommendations.indexOf(rec);
    const others = shown.recommendations.filter((r) => r !== rec);
    const avoid = cleanOut(list.ranOut);
    shown.recommendations.forEach((r) => {
      if (!avoid.some((w) => wineKey(w.wine, w.vintage) === wineKey(r.wine, r.vintage))) avoid.push({ wine: r.wine, vintage: r.vintage });
    });
    const none = 'Nothing else on this list suits your dish. Your other picks still stand.';
    let next = null;
    try {
      const ai = window.CorkAI;
      if (!ai || typeof ai.recommend !== 'function') throw missingAI();
      const input = requestFor(list, inputsOf(shown), avoid);
      input.replace = { role: roleOf(rec), keep: others.filter((r) => !isOut(list, r.wine, r.vintage)).map((r) => Object.assign({}, r)) };
      // Stop must free the queue even if the request itself is slow to notice.
      const stopped = new Promise((resolve) => state.ctl.signal.addEventListener('abort', () => resolve(null)));
      const res = await Promise.race([retryAfterHidden(() => ai.recommend(input, { signal: state.ctl.signal }), state.ctl.signal), stopped]);
      if (stale()) return;
      next = cleanRecs(res && res.recommendations)
        .find((r) => !avoid.some((w) => wineKey(w.wine, w.vintage) === wineKey(r.wine, r.vintage))) || null;
      if (!next) { state.status = 'none'; state.message = none; }
    } catch (err) {
      if (stale()) return;
      const e = normaliseError(err);
      if (e.code === 'cancelled') { stopSwap(rec); return; }
      state.status = e.code === 'no_match' ? 'none' : 'error';
      state.message = e.code === 'no_match' ? none : e.message;
    }
    if (next) {
      next.profile = roleOf(rec);
      next.replaces = rec.wine;
      shown.recommendations[at] = next;
      swaps.delete(rec);
    }
    redrawPick(rec, next || rec, true);
    persist();
    if (ui.picksOpen || ui.step !== 3) {
      toast(next ? 'Your new pick is ready.' : 'We could not find another wine.', { label: 'Show', run: () => goToStep(3) });
    }
  }

  /* ------------------------------------------------------------------ show the waiter */

  let waiter = null;               // the open card: { node, opener, lock, refit, shown }

  function wineFor(rec) {
    const wines = read ? read.wines : [];
    const sameName = wines.filter((w) => w.name === rec.wine);
    return sameName.find((w) => w.vintage === rec.vintage && w.price === rec.price && w.glassPrice === rec.glassPrice)
      || sameName.find((w) => w.vintage === rec.vintage) || sameName[0]
      || wines.find((w) => w.name.toLowerCase() === rec.wine.toLowerCase()) || null;
  }

  const askedByGlass = () => !!results && inputsOf(results).prefs.indexOf('By the glass only') !== -1;

  // What the card shows: the glass price when that is what was asked for (or all there is), otherwise the bottle.
  function priceParts(price, glassPrice, byGlass) {
    if (glassPrice && (byGlass || !price)) return [glassPrice, 'by the glass'];
    return price ? [price, /\(/.test(price) ? '' : 'bottle'] : ['', ''];   // "(37.5cl)" already says what it buys
  }

  function waiterFromRec(rec) {
    const wine = wineFor(rec);
    const price = priceParts(rec.price, rec.glassPrice, askedByGlass());
    return { wine: rec.wine, vintage: rec.vintage, price: price[0], unit: price[1], section: wine ? wine.section : '' };
  }

  function waiterFromPick(pick) {
    let price = priceParts(pick.price, pick.glassPrice, pick.byGlass === '1');
    if (!price[0]) price = [str(pick.priceOnMenu), ''];       // picks saved before the two prices were kept apart
    return { wine: pick.wine, vintage: pick.vintage, price: price[0], unit: price[1], section: str(pick.section) };
  }

  const isWaiterOpen = () => !!waiter;

  // The wine's name as large as the card allows without breaking a word or needing to scroll.
  function fitWaiter() {
    if (!waiter) return;
    const body = waiter.node.querySelector('.waiter-body');
    const name = waiter.node.querySelector('.waiter-name');
    name.classList.remove('is-long');
    let low = 26, high = 112;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      name.style.fontSize = mid + 'px';
      if (name.scrollWidth <= name.clientWidth && body.scrollHeight <= body.clientHeight) low = mid; else high = mid - 1;
    }
    name.style.fontSize = low + 'px';
    if (name.scrollWidth > name.clientWidth) name.classList.add('is-long');
  }

  async function holdScreen(card) {
    try {
      if (!navigator.wakeLock || card.lock) return;
      const lock = await navigator.wakeLock.request('screen');
      if (waiter !== card) { await lock.release(); return; }
      card.lock = lock;
      lock.addEventListener('release', () => { if (card.lock === lock) card.lock = null; });
    } catch (err) { /* refused (battery saver, or this view does not allow it): the card still works */ }
  }

  function openWaiter(info, opener) {
    closeWaiter();
    const close = button('waiter-close', 'Close', () => closeWaiter());
    const vintage = info.vintage && info.wine.indexOf(info.vintage) === -1 ? info.vintage : '';
    const node = el('dialog', { class: 'waiter', 'aria-modal': 'true', 'aria-labelledby': 'waiterName', 'aria-describedby': 'waiterDetails' }, [
      el('div', { class: 'waiter-body' }, [
        el('div', { class: 'waiter-text' }, [
          el('h2', { class: 'waiter-name', id: 'waiterName' }, [info.wine]),
          el('div', { id: 'waiterDetails' }, [
            vintage ? el('p', { class: 'waiter-vintage' }, [vintage]) : null,
            info.price ? el('p', { class: 'waiter-price' }, [info.price, info.unit ? ' ' : null,
              info.unit ? el('span', { class: 'waiter-unit' }, [info.unit]) : null]) : null,
            info.section ? el('p', { class: 'waiter-section' }, ['Listed under ' + info.section]) : null
          ])
        ])
      ]),
      close
    ]);
    node.addEventListener('cancel', (e) => { e.preventDefault(); closeWaiter(); });
    node.addEventListener('close', () => { if (waiter && waiter.node === node) closeWaiter(); });
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeWaiter(); } });
    document.body.append(node);
    const card = { node: node, opener: opener, lock: null, refit: () => fitWaiter(),
      shown: () => { if (!document.hidden) holdScreen(card); } };
    waiter = card;
    try { node.showModal(); } catch (err) { node.setAttribute('open', ''); }
    fitWaiter();
    close.focus();
    window.addEventListener('resize', card.refit);
    document.addEventListener('visibilitychange', card.shown);   // the lock is dropped whenever the page is hidden
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(card.refit);
    holdScreen(card);
  }

  function closeWaiter() {
    const card = waiter;
    if (!card) return;
    waiter = null;
    window.removeEventListener('resize', card.refit);
    document.removeEventListener('visibilitychange', card.shown);
    if (card.lock) { try { card.lock.release().catch(() => {}); } catch (err) { /* already released */ } }
    try { card.node.close(); } catch (err) { /* never opened as a dialog */ }
    card.node.remove();
    if (card.opener && card.opener.isConnected) card.opener.focus({ preventScroll: true });
    else focusNode(dom.results.querySelector('h2'));
  }

  function scanDifferentList() {
    cancelRun();
    clearPhotos();
    dropRead();
    lastError = null;
    renderPhotos();
    renderReadStatus();
    goToStep(1);
  }

  /* ------------------------------------------------------------------ copy and share */

  function legacyCopy(text) {
    try {
      const active = document.activeElement;
      const area = el('textarea', { class: 'visually-hidden', readonly: true, 'aria-hidden': 'true' }, []);
      area.value = text;
      document.body.append(area);
      area.select();
      area.setSelectionRange(0, text.length);       // iOS Safari does not always select a read-only field
      const ok = document.execCommand('copy');
      area.remove();
      if (active && active.focus) active.focus();
      return !!ok;
    } catch (err) { return false; }
  }

  // Runs inside the click handler, as the host frame requires for clipboard writes.
  function copyText(text, okMessage, failMessage) {
    const done = okMessage || 'Name copied.';
    let settled = false;
    const ok = () => { if (!settled) { settled = true; toast(done); } };
    const fail = () => {
      if (settled) return;
      settled = true;
      toast(legacyCopy(text) ? done : failMessage || "Couldn't copy here. Press and hold the name to copy it.");
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(ok, fail);
        return;
      }
    } catch (err) { /* fall through to the older way */ }
    fail();
  }

  const oneLine = (text) => str(text).replace(/\s+/g, ' ');

  // "Safe Bet: Pinot Noir 2020, £62 on the list. Why it suits the dish." Parts that are not known are left out.
  function pickLine(p) {
    const name = oneLine(nameWithVintage(p.wine, p.vintage));
    const why = oneLine(p.why);
    return (p.profile ? oneLine(p.profile) + ': ' : '') + name + (p.price ? ', ' + oneLine(p.price) + ' on the list' : '') + '.'
      + (why ? ' ' + why : '');
  }

  const menuPrice = (rec) => rec.price || (rec.glassPrice ? rec.glassPrice + ' a glass' : '');
  const recLine = (rec) => pickLine({ profile: rec.profile, wine: rec.wine, vintage: rec.vintage, price: menuPrice(rec), why: rec.reason });
  const withDish = (dish, line) => (dish ? 'With ' + oneLine(dish) + ': ' : '') + line;

  // The one call to the share sheet, used on the public website only. It must run inside a click handler with nothing
  // awaited first. Returns false when the data cannot be shared; `otherwise` runs if the sheet refuses it later.
  function openShareSheet(data, otherwise) {
    try {
      if (typeof navigator.canShare === 'function' && !navigator.canShare(data)) return false;
      navigator.share(data).then(() => {}, (err) => {
        // AbortError: the viewer closed the sheet. InvalidStateError: a sheet is already open. Neither is a fault.
        if (!err || (err.name !== 'AbortError' && err.name !== 'InvalidStateError')) otherwise();
      });
      return true;
    } catch (err) { return false; }
  }

  // Opens the phone's share sheet on the public website. The frame inside Claude refuses it, so there (and in any
  // browser without it) the same text is copied instead. Runs inside the click handler, as both need a tap.
  function shareText(text, copiedMessage) {
    const full = STANDALONE ? text + '\nFound with Corkboard: ' + SITE_URL : text;
    const copy = () => copyText(full, copiedMessage, "Couldn't share or copy here.");
    const data = { text: full };
    if (STANDALONE && typeof navigator.share === 'function' && openShareSheet(data, copy)) return;
    copy();
  }

  // The glyph is drawn by the stylesheet.
  const shareButton = (wine, onclick) => button('share-btn', '', onclick, { 'aria-label': 'Share ' + wine, title: 'Share' });

  /* ------------------------------------------------------------------ saved picks */

  function cleanPick(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const wine = str(raw.wine, 300);
    if (!wine) return null;
    let dish = str(raw.dish, 300);
    if (dish === OLD_NO_DISH) dish = '';
    const extra = {};                                   // only picks saved since these were kept have them
    [['say', 120], ['price', 60], ['glassPrice', 60], ['section', 100], ['byGlass', 1]].forEach(([key, max]) => {
      if (str(raw[key], max)) extra[key] = str(raw[key], max);
    });
    return Object.assign(extra, {
      id: str(raw.id, 60) || newId('p'),
      wine: wine,
      vintage: str(raw.vintage, 30),
      dish: dish,
      priceOnMenu: str(raw.priceOnMenu, 80),
      profile: str(raw.profile, 40),              // role and reason are kept for sharing; picks saved earlier have neither
      reason: str(raw.reason, 1200),
      description: str(raw.description, 600),
      priceRange: str(raw.priceRange, 200),
      whereToBuy: str(raw.whereToBuy, 300),
      savedAt: str(raw.savedAt, 40)
    });
  }

  function loadPicks() {
    const raw = readStore('localStorage', PICKS_KEY);
    if (raw == null) return;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const seen = new Set();
      picks = parsed.map(cleanPick).filter(Boolean).map((p) => {
        if (seen.has(p.id)) p.id = newId('p');
        seen.add(p.id);
        return p;
      });
    } catch (err) { /* unreadable data: keep what we have in memory */ }
  }

  function storePicks() {
    const kept = writeStore('localStorage', PICKS_KEY, JSON.stringify(picks));   // when this fails the in-memory copy still backs the UI
    syncPicksCount();
    return kept;
  }

  /* ------------------------------------------------------------------ keeping picks safe (public website only) */

  let askedToKeep = false;
  // Asks the browser not to clear this site's storage. Quiet: nothing is shown and a refusal changes nothing.
  // Firefox is left out because it would show the viewer a permission prompt.
  function askToKeep() {
    if (!STANDALONE || askedToKeep || /Firefox\//.test(navigator.userAgent)) return;
    askedToKeep = true;
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        navigator.storage.persist().then(() => {}, () => {});
      }
    } catch (err) { /* not available here */ }
  }

  // iPhone or iPad Safari, not opened from the home screen: there Safari clears a site's storage after a week of
  // use without a visit. iPadOS reports itself as a Mac, hence the touch check.
  function safariMayClear() {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (!ios || !/Safari\//.test(ua) || /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua)) return false;
    return navigator.standalone !== true
      && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  function syncPicksCount() {
    const n = picks.length;
    if (dom.picksCount) {
      dom.picksCount.textContent = n ? String(n) : '';
      dom.picksCount.hidden = n === 0;
    }
    if (dom.picksLink) dom.picksLink.setAttribute('aria-label', n ? 'My picks, ' + n + ' saved' : 'My picks');
  }

  const findSaved = (rec) => results
    ? picks.find((p) => p.wine === rec.wine && p.vintage === rec.vintage && p.dish === results.dish)
    : null;

  // "Remember this pick" is a toggle: pressed once it is saved, and a second tap removes the pick again (with Undo).
  function syncSaveButton(btn) {
    const saved = btn._rec ? findSaved(btn._rec) : null;
    const busy = !!saved && enriching.has(saved.id);
    const done = !!saved && !busy;
    btn.textContent = busy ? 'Saving...' : saved ? 'Remembered' : 'Remember this pick';
    btn.classList.toggle('saved', done);
    btn.setAttribute('aria-pressed', done ? 'true' : 'false');
    if (busy) { btn.setAttribute('aria-busy', 'true'); btn.setAttribute('aria-disabled', 'true'); }
    else { btn.removeAttribute('aria-busy'); btn.removeAttribute('aria-disabled'); }
  }

  function syncSaveButtons() {
    Array.prototype.forEach.call(dom.results.querySelectorAll('.btn-save'), syncSaveButton);
  }

  // The pick is stored straight away, then CorkAI.enrich adds the tasting note and retail details when it answers.
  // If that request fails the pick simply stays as it is.
  function toggleSave(rec) {
    const saved = findSaved(rec);
    if (!saved) { savePick(rec); return; }
    if (enriching.has(saved.id)) return;          // still saving: ignore extra taps
    forgetPick(saved.id);
    syncSaveButtons();
  }

  function savePick(rec) {
    if (!results || findSaved(rec)) { syncSaveButtons(); return; }
    if (picks.length >= MAX_PICKS) { toast('My picks is full. Remove one to save another.'); return; }
    const pick = cleanPick({
      id: newId('p'), wine: rec.wine, vintage: rec.vintage, dish: results.dish,
      priceOnMenu: menuPrice(rec), profile: rec.profile, reason: rec.reason,
      say: rec.say, price: rec.price, glassPrice: rec.glassPrice, section: (wineFor(rec) || {}).section, byGlass: askedByGlass() ? '1' : '',
      savedAt: new Date().toISOString()
    });
    picks.unshift(pick);
    enriching.add(pick.id);
    if (!storePicks()) toast('Remembered for now, but this browser could not store it for next time.');
    askToKeep();
    syncSaveButtons();

    const finish = (info) => {
      enriching.delete(pick.id);
      const stored = picks.find((p) => p.id === pick.id);
      if (stored && info && typeof info === 'object') {
        stored.description = str(info.description, 600);
        stored.priceRange = str(info.priceRange, 200);
        stored.whereToBuy = str(info.whereToBuy, 300);
        storePicks();
      }
      syncSaveButtons();
      if (ui.picksOpen) refreshPicks();
    };
    let pending;
    try {
      const ai = window.CorkAI;
      if (!ai || typeof ai.enrich !== 'function') throw missingAI();
      pending = Promise.resolve(ai.enrich({ wine: rec.wine, vintage: rec.vintage, priceOnMenu: rec.price, currencyHint: money.hint }, {}));
    } catch (err) { pending = Promise.reject(err); }
    pending.then(finish, () => finish(null));
  }

  function formatSavedDate(iso) {
    try {
      const d = new Date(iso);
      if (!iso || isNaN(d.getTime())) return '';
      return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (err) { return ''; }
  }

  function retailText(text) {
    let t = str(text).replace(/[\s,;:-]*\(?\bretail\b\)?\.?$/i, '').replace(/\.$/, '').trim();
    if (!t) return '';
    if (!/\b(retail|typical|typically)\b/i.test(t)) t = 'Typical retail ' + t;
    return t;
  }

  function renderPicks() {
    const box = dom.results;
    box.append(el('h2', null, ['My picks']));
    if (!picks.length) {
      box.append(el('div', { class: 'empty-state' }, [
        el('p', null, ['Nothing saved yet. Tap "Remember this pick" on a recommendation to keep it here.'])
      ]));
    }
    picks.forEach((pick, i) => {
      const meta = [
        pick.vintage ? (/^\d{4}$/.test(pick.vintage) ? pick.vintage + ' vintage' : pick.vintage) : '',
        pick.dish ? 'With ' + pick.dish : '',
        formatSavedDate(pick.savedAt),
        pick.priceOnMenu ? pick.priceOnMenu + ' on the list' : ''
      ].filter(Boolean).join(' \u00b7 ');
      const buy = [retailText(pick.priceRange), str(pick.whereToBuy).replace(/\.$/, '')].filter(Boolean).join(' \u00b7 ');
      const waiting = enriching.has(pick.id);
      box.append(el('article', { class: 'history-item' }, [
        el('div', { class: 'pick-head' }, [
          el('h3', null, [pick.wine]),
          shareButton(pick.wine, () => shareText(withDish(pick.dish, pickLine({ profile: pick.profile, wine: pick.wine,
            vintage: pick.vintage, price: pick.priceOnMenu, why: pick.reason || pick.description })), 'Pick copied.'))
        ]),
        sayLine(pick.say),
        meta ? el('p', { class: 'pick-meta' }, [meta]) : null,
        pick.description ? el('p', { class: 'reason' }, [pick.description]) : null,
        buy ? el('p', { class: 'pick-meta' }, [buy])
          : waiting ? el('p', { class: 'pick-meta' }, ['Looking up tasting notes and typical prices...']) : null,
        button('btn-waiter', 'Show the waiter', (e) => openWaiter(waiterFromPick(pick), e.currentTarget)),
        el('div', { class: 'result-actions' }, [
          button('icon-btn', '\u2191', () => movePick(pick.id, -1), { 'aria-label': 'Move up', disabled: i === 0 }),
          button('icon-btn', '\u2193', () => movePick(pick.id, 1), { 'aria-label': 'Move down', disabled: i === picks.length - 1 }),
          button('link-btn icon-btn', 'Copy name', () => copyText(nameWithVintage(pick.wine, pick.vintage))),
          button('link-btn icon-btn', 'Remove', () => removePick(pick.id))
        ])
      ]));
    });
    if (STANDALONE) {
      if (picks.length && safariMayClear()) {
        box.append(el('p', { class: 'pick-meta keep-note' }, [
          'Safari can delete saved picks if you do not visit Corkboard for a week. To keep them, back them up below, '
          + 'or add Corkboard to your home screen and restore the backup there.'
        ]));
      }
      box.append(el('div', { class: 'result-actions backup-actions' }, [
        picks.length ? button('icon-btn', 'Save a backup', saveBackup) : null,
        button('icon-btn', 'Restore from a backup', () => backupInput().click())
      ]));
    }
    const backLabel = ui.step === 3 && (results || run || lastError) ? 'Back to your pairing'
      : ui.step >= 2 && hasList() ? 'Back to your meal' : 'Back to scanning';
    box.append(button('btn-ghost', backLabel, closePicks));
  }

  function movePick(id, dir) {
    const from = picks.findIndex((p) => p.id === id);
    const to = from + dir;
    if (from === -1 || to < 0 || to >= picks.length) return;
    const moved = picks.splice(from, 1)[0];
    picks.splice(to, 0, moved);
    storePicks();
    renderStep3();
    const card = dom.results.querySelectorAll('.history-item')[to];
    if (card) {
      const same = card.querySelector('[aria-label="' + (dir < 0 ? 'Move up' : 'Move down') + '"]');
      const other = card.querySelector('[aria-label="' + (dir < 0 ? 'Move down' : 'Move up') + '"]');
      (same && !same.disabled ? same : other).focus();
    }
  }

  // Removes a saved pick and offers Undo in a toast. Returns where it was in the list, or -1.
  function forgetPick(id) {
    const at = picks.findIndex((p) => p.id === id);
    if (at === -1) return -1;
    const removed = picks.splice(at, 1)[0];
    storePicks();
    toast('Pick removed', {
      label: 'Undo',
      run: () => {
        if (picks.some((p) => p.id === removed.id)) return;
        picks.splice(Math.min(at, picks.length), 0, removed);
        storePicks();
        if (ui.picksOpen) refreshPicks(); else syncSaveButtons();
      }
    });
    return at;
  }

  function removePick(id) {
    const at = forgetPick(id);
    if (at === -1) return;
    renderStep3();
    const cards = dom.results.querySelectorAll('.history-item');
    if (cards.length) cards[Math.min(at, cards.length - 1)].querySelector('.result-actions button:last-child').focus();
    else focusNode(dom.results.querySelector('h2'));
  }

  // Redraws the open My picks view after a change that did not come from a tap inside it, keeping keyboard focus.
  function refreshPicks() {
    const index = (list, node) => Array.prototype.indexOf.call(list, node);
    const active = document.activeElement;
    const card = active && active.closest ? active.closest('.history-item') : null;
    const pos = card && dom.results.contains(card)
      ? { card: index(dom.results.querySelectorAll('.history-item'), card), btn: index(card.querySelectorAll('button'), active) } : null;
    renderStep3();
    if (!pos) return;
    const nextCard = dom.results.querySelectorAll('.history-item')[pos.card];
    const nextBtn = nextCard ? nextCard.querySelectorAll('button')[pos.btn] : null;
    if (nextBtn && !nextBtn.disabled) nextBtn.focus();
  }

  /* ------------------------------------------------------------------ backup of saved picks (public website only) */

  const BACKUP_NAME = 'corkboard-picks.json';

  function saveBackup() {
    try {
      const data = { app: 'corkboard', kind: 'picks', version: 1, savedAt: new Date().toISOString(), picks: picks };
      const json = JSON.stringify(data, null, 2);
      // Opened from an iPhone or iPad home screen, a download link is unreliable: hand the file to the share sheet.
      if (navigator.standalone === true && shareBackup(json)) return;
      downloadBackup(json);
    } catch (err) { toast("Couldn't save a backup in this browser."); }
  }

  function shareBackup(json) {
    try {
      if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
      const data = { files: [new File([json], BACKUP_NAME, { type: 'application/json' })] };
      return openShareSheet(data, () => downloadBackup(json));
    } catch (err) { return false; }     // no File constructor, say
  }

  function downloadBackup(json) {
    try {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = el('a', { href: url, download: BACKUP_NAME, hidden: true }, []);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);     // some phones read the file only after the viewer confirms
    } catch (err) { toast("Couldn't save a backup in this browser."); }
  }

  // Kept outside the picks view, so redrawing that view while the file picker is open does not lose the answer.
  let backupPicker = null;
  function backupInput() {
    if (!backupPicker) {
      backupPicker = el('input', { type: 'file', id: 'backupInput', class: 'visually-hidden', accept: '.json,application/json',
        tabindex: '-1', 'aria-hidden': 'true' }, []);
      backupPicker.addEventListener('change', () => {
        const file = backupPicker.files && backupPicker.files[0];
        if (file) restoreBackup(file).then((message) => { backupPicker.value = ''; toast(message); });
      });
      document.body.append(backupPicker);
    }
    return backupPicker;
  }

  // Only plain text and numbers count as field values; cleanPick() then trims them and drops every unknown field.
  function pickFromBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const plain = {};
    Object.keys(raw).forEach((key) => {
      if (key !== '__proto__' && (typeof raw[key] === 'string' || typeof raw[key] === 'number')) plain[key] = raw[key];
    });
    const pick = cleanPick(plain);
    return pick && { pick: pick, hasId: !!str(plain.id) };
  }

  // Merges a backup into the saved picks and resolves to the sentence to show. Picks already here are left as they are.
  async function restoreBackup(file) {
    const NOT_OURS = 'That file is not a Corkboard backup';
    let data = null;
    try {
      if (file.size > MAX_BACKUP_BYTES) return NOT_OURS;
      data = JSON.parse(await file.text());
    } catch (err) { return NOT_OURS; }
    if (!data || data.app !== 'corkboard' || data.kind !== 'picks' || data.version !== 1 || !Array.isArray(data.picks)) return NOT_OURS;
    const found = data.picks.map(pickFromBackup).filter(Boolean);
    if (!found.length) return data.picks.length ? NOT_OURS : 'That backup has no picks in it';

    const ids = new Set(picks.map((p) => p.id));
    const same = (a, b) => a.wine === b.wine && a.vintage === b.vintage && a.dish === b.dish && a.savedAt === b.savedAt;
    let added = 0, noRoom = 0;
    found.forEach((item) => {
      const pick = item.pick;
      if (ids.has(pick.id) || (!item.hasId && picks.some((p) => same(p, pick)))) return;
      if (picks.length >= MAX_PICKS) { noRoom++; return; }
      ids.add(pick.id);
      picks.push(pick);
      added++;
    });
    const kept = added ? storePicks() : true;
    if (added) askToKeep();
    if (added && ui.picksOpen) {
      refreshPicks();
      const again = dom.results.querySelector('.backup-actions button:last-child');
      if (again && (!document.activeElement || document.activeElement === document.body)) again.focus({ preventScroll: true });
    }
    if (!added) return noRoom ? 'My picks is full, so nothing was restored' : 'Those picks are already here';
    return plural(added, 'pick') + ' restored' + (noRoom ? '. My picks is full, so ' + noRoom + ' did not fit' : '')
      + (kept ? '' : ', but this browser could not store them for next time');
  }

  /* ------------------------------------------------------------------ chips and toggles */

  function syncPressed(container, isOn) {
    Array.prototype.forEach.call(container.querySelectorAll('button[data-val]'), (btn) => {
      const on = !!isOn(btn.dataset.val);
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncForm() {
    syncPressed(dom.prefChips, (val) => form.prefs.has(val));
    syncPressed(dom.budgetChips, (val) => val === form.budget);
    syncPressed(dom.verbosity, (val) => val === form.verbosity);
  }

  function wireForm() {
    Array.prototype.forEach.call(dom.budgetChips.querySelectorAll('button[data-val]'), (chip) => {
      chip.textContent = budgetLabel(chip.dataset.val, money);
    });
    const onPick = (container, handler) => container.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('button[data-val]') : null;
      if (!btn || !container.contains(btn)) return;
      handler(btn.dataset.val);
      syncForm();
      persist();
    });
    onPick(dom.prefChips, (val) => { if (form.prefs.has(val)) form.prefs.delete(val); else form.prefs.add(val); });
    onPick(dom.budgetChips, (val) => { form.budget = val === form.budget ? 'any' : val; });
    onPick(dom.verbosity, (val) => { form.verbosity = val === 'brief' ? 'brief' : 'full'; });

    dom.dish.setAttribute('maxlength', '300');
    dom.dish.setAttribute('enterkeyhint', 'go');
    dom.dish.addEventListener('input', persistSoon);
    dom.dish.addEventListener('keydown', (e) => {
      // Enter (the keyboard's Go key) starts the pairing; Shift+Enter still makes a new line.
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      dom.toStep3.click();
    });
  }

  /* ------------------------------------------------------------------ keeping state across reloads */

  function snapshot() {
    return {
      v: 1,
      step: ui.step,
      picksOpen: ui.picksOpen,
      dish: String(dom.dish.value || '').slice(0, 300),
      prefs: Array.from(form.prefs),
      budget: form.budget,
      verbosity: form.verbosity,
      photoCount: photos.length,                  // a number only: photos themselves are never stored
      read: read && read.status === 'done'
        ? { id: read.id, readAt: read.readAt, wines: read.wines, truncated: read.truncated, pagesRead: read.pagesRead,
          ranOut: read.ranOut || [] } : null,
      results: results
        ? { key: results.key, readId: results.readId, dish: results.dish, recommendations: results.recommendations, note: results.note } : null
    };
  }

  let persistTimer = 0;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = 0;
    try { writeStore('sessionStorage', SESSION_KEY, JSON.stringify(snapshot())); } catch (err) { /* state stays in memory */ }
    storeList();
  }
  function persistSoon() {
    if (!persistTimer) persistTimer = setTimeout(persist, 400);
  }

  function restore(data) {
    if (!data || typeof data !== 'object' || data.v !== 1) return false;
    dom.dish.value = typeof data.dish === 'string' ? data.dish.slice(0, 300) : '';
    const knownPrefs = Array.prototype.map.call(dom.prefChips.querySelectorAll('button[data-val]'), (b) => b.dataset.val);
    (Array.isArray(data.prefs) ? data.prefs : []).forEach((val) => { if (knownPrefs.indexOf(val) !== -1) form.prefs.add(val); });
    if (['any', 'low', 'mid', 'high'].indexOf(data.budget) !== -1) form.budget = data.budget;
    form.verbosity = data.verbosity === 'brief' ? 'brief' : 'full';

    if (data.read && typeof data.read === 'object') {
      const wines = cleanWines(data.read.wines);
      if (wines.length) {
        read = { id: str(data.read.id, 60) || newId('r'), status: 'done', ctl: null, stage: 'reading', winesSoFar: wines.length,
          readAt: Number(data.read.readAt) || 0, wines: wines, truncated: !!data.read.truncated, pagesRead: Math.max(0, Math.floor(Number(data.read.pagesRead)) || 0),
          ranOut: cleanOut(data.read.ranOut), error: null, promise: null };
      }
    }
    if (read && data.results && typeof data.results === 'object' && data.results.readId === read.id) {
      const recs = cleanRecs(data.results.recommendations);
      if (recs.length) {
        results = { key: str(data.results.key, 4000), readId: read.id, dish: str(data.results.dish, 300),
          recommendations: recs, note: str(data.results.note, 600) };
      }
    }
    let step = data.step === 2 || data.step === 3 ? data.step : 1;
    if (step === 3 && !results) step = 2;
    if (step === 2 && !read) step = 1;
    ui.step = step;
    ui.picksOpen = data.picksOpen === true;
    if (Number(data.photoCount) > 0 && !read && !cameraLost) {
      toast('The page reloaded, so your photos need adding again.');
    }
    return true;
  }

  /* ------------------------------------------------------------------ tonight's list, kept after the page is closed */

  // A read time in the future means the device clock moved: treat it like an expired one.
  const isFresh = (readAt) => readAt > 0 && readAt <= Date.now() + 60000 && Date.now() - readAt < LIST_TTL;

  // What this tab was doing before it was closed or reloaded. Phones bring tabs back days later, and a list that old is
  // not tonight's: start afresh then, with My picks left open if it was.
  function lastSession() {
    const data = JSON.parse(readStore('sessionStorage', SESSION_KEY) || 'null');
    if (!data || !data.read || isFresh(Number(data.read.readAt))) return data;
    return { v: data.v, picksOpen: data.picksOpen, verbosity: data.verbosity };
  }

  // The saved list as a restore()-able snapshot, or null. Anything expired or unreadable is deleted on the way.
  function loadList() {
    const raw = readStore('localStorage', LIST_KEY);
    if (raw == null) return null;
    try {
      const data = JSON.parse(raw);
      if (data && data.v === 1 && data.read && isFresh(Number(data.read.readAt)) && cleanWines(data.read.wines).length) return data;
    } catch (err) { /* unreadable: deleted below */ }
    dropStore('localStorage', LIST_KEY);
    return null;
  }

  // Runs with every persist(), so the dish, the preferences and the last results are kept along with the list.
  // While a new list is being scanned the previous one stays put, and is replaced once the new one has been read.
  function storeList() {
    if (!read || read.status !== 'done' || !isFresh(read.readAt)) return;
    if (read.readAt <= Number(readStore('localStorage', FORGOT_KEY))) return;      // forgotten, perhaps in another tab
    const saved = loadList();
    if (saved && Number(saved.read.readAt) > read.readAt) return;     // another tab has read a newer list
    try { writeStore('localStorage', LIST_KEY, JSON.stringify(snapshot())); } catch (err) { /* only this tab keeps it */ }
  }

  function agoText(readAt) {
    const mins = Math.floor(Math.max(0, Date.now() - readAt) / 60000);
    if (mins < 1) return 'just now';
    return mins < 60 ? plural(mins, 'minute') + ' ago' : plural(Math.floor(mins / 60), 'hour') + ' ago';
  }

  function renderSavedList() {
    const box = dom.savedList;
    if (!box) return;
    const data = offeringList && !read && !photos.length ? loadList() : null;
    box.textContent = '';
    box.hidden = !data;
    if (!data) return;
    box.append(
      el('h3', { id: 'savedListTitle' }, ["Tonight's list is still here"]),
      el('p', { class: 'list-meta' }, [plural(cleanWines(data.read.wines).length, 'wine') + ', read ' + agoText(Number(data.read.readAt))]),
      el('div', { class: 'result-actions' }, [
        button('btn-save', 'Use this list', useSavedList),
        button('icon-btn', 'Forget it', forgetSavedList)
      ])
    );
  }

  function useSavedList() {
    if (pendingAdds) { toast('Still adding your photo. Try again in a moment.'); return; }
    const data = loadList();
    if (!data) {
      toast('That list is no longer kept. Scan it again to carry on.');
      renderSavedList();
      focusNode($('step1Title'));
      return;
    }
    const typed = dom.dish.value.trim() ? snapshot() : null;          // a dish typed since then wins over the saved one
    offeringList = false;
    form.prefs.clear();
    restore(Object.assign({}, data, { step: 2, picksOpen: false, photoCount: 0 },
      typed ? { dish: typed.dish, prefs: typed.prefs, budget: typed.budget, verbosity: typed.verbosity } : {}));
    syncForm();
    renderSavedList();
    goToStep(2);
  }

  function forgetSavedList() {
    offeringList = false;
    const data = loadList();
    if (data) writeStore('localStorage', FORGOT_KEY, String(Number(data.read.readAt)));
    dropStore('localStorage', LIST_KEY);
    renderSavedList();
    toast('List forgotten.');
    focusNode($('step1Title'));
  }

  /* ------------------------------------------------------------------ ambient glow */

  // A soft glow that follows the finger or pointer, then settles and stops. It never animates while idle, while the
  // tab is hidden, or when the viewer prefers reduced motion, and never runs more than one animation loop.
  function initGlow() {
    const glow = $('ambientGlow');
    if (!glow || !window.requestAnimationFrame) return;
    const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let raf = 0, skip = false;
    let targetX = window.innerWidth / 2, targetY = window.innerHeight * 0.3;
    let curX = targetX, curY = targetY;
    // A second, wider halo trails behind the first, which gives the background some depth as you move.
    let haloX = window.innerWidth * 0.72, haloY = window.innerHeight * 0.64;   // matches the CSS resting place
    let pulseTimer = 0;

    const calm = () => !!(mq && mq.matches);
    const shouldRun = () => !document.hidden && !calm();

    // Wine-themed parallax: three depths of line drawings (grapes, glasses, bottles, vine leaves, corks,
    // corkscrews) behind the page. Nearer layers shift further as the finger or pointer moves and as the
    // page scrolls. Fixed positions, so the page looks the same on every visit.
    // [layer, shape, left %, top vh, size rem, turn deg]
    const MOTIFS = [
      ['far', 'grapes', 6, 7, 3.2, -14], ['far', 'leaf', 76, 15, 2.8, 22], ['far', 'glass', 34, 43, 3, 10],
      ['far', 'cork', 84, 63, 2.2, -30], ['far', 'bottle', 12, 86, 3.6, 16], ['far', 'corkscrew', 58, 112, 3, -8],
      ['far', 'grapes', 82, 138, 3.2, 12], ['far', 'leaf', 20, 160, 2.8, -20], ['far', 'glass', 50, 186, 3, -12],
      ['mid', 'bottle', 86, 3, 5, 14], ['mid', 'glass', 3, 30, 4.6, -10], ['mid', 'corkscrew', 68, 49, 4.2, 24],
      ['mid', 'grapes', 16, 71, 4.8, 8], ['mid', 'leaf', 88, 96, 4.4, -18], ['mid', 'cork', 8, 124, 3.4, 30],
      ['mid', 'glass', 74, 150, 4.6, 12], ['mid', 'bottle', 30, 178, 5, -16],
      ['near', 'leaf', 60, 21, 7, -24], ['near', 'grapes', 90, 41, 7.5, 16], ['near', 'glass', -3, 57, 8, 12],
      ['near', 'bottle', 78, 117, 9, -12], ['near', 'corkscrew', 5, 149, 7, 20], ['near', 'grapes', 52, 196, 7.5, -10],
    ];
    const layers = {};
    ['far', 'mid', 'near'].forEach((name) => {
      layers[name] = el('div', { class: 'parallax ' + name });
      glow.append(layers[name]);
    });
    MOTIFS.forEach(([layer, shape, left, top, size, turn]) => {
      const m = el('i', { class: 'motif ' + shape });
      m.style.left = left + '%';
      m.style.top = top + 'vh';
      m.style.setProperty('--size', size + 'rem');
      m.style.setProperty('--turn', turn + 'deg');
      layers[layer].append(m);
    });
    const near = (a, b) => Math.abs(a - b) < 0.5;
    const settled = () => near(targetX, curX) && near(targetY, curY) && near(targetX, haloX) && near(targetY, haloY);
    const paint = () => {
      glow.style.setProperty('--gx', curX.toFixed(1) + 'px'); glow.style.setProperty('--gy', curY.toFixed(1) + 'px');
      glow.style.setProperty('--hx', haloX.toFixed(1) + 'px'); glow.style.setProperty('--hy', haloY.toFixed(1) + 'px');
      // -1..1 from the middle of the screen; the layers move against the pointer, which reads as depth
      glow.style.setProperty('--px', (-(curX / Math.max(1, window.innerWidth) - 0.5) * 2).toFixed(3));
      glow.style.setProperty('--py', (-(curY / Math.max(1, window.innerHeight) - 0.3) * 2).toFixed(3));
    };
    // A tap makes the glow swell for a moment (a CSS transition; one timer, no loop).
    function pulse() {
      if (calm()) return;
      glow.classList.add('is-pulse');
      window.clearTimeout(pulseTimer);
      pulseTimer = window.setTimeout(() => glow.classList.remove('is-pulse'), 480);
    }

    function tick() {
      raf = 0;
      skip = !skip;
      if (!skip) {                                // paint every other frame: plenty for a slow glow
        curX += (targetX - curX) * 0.11;
        curY += (targetY - curY) * 0.11;
        haloX += (targetX - haloX) * 0.06;
        haloY += (targetY - haloY) * 0.06;
        paint();
      }
      if (!settled()) schedule();                 // at rest the loop stops: an idle page costs nothing
    }
    function schedule() {
      if (!raf && shouldRun()) raf = window.requestAnimationFrame(tick);
    }
    function sync() {
      if (shouldRun()) { if (!settled()) schedule(); return; }
      if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      if (calm()) {                                // a still background, no movement
        glow.style.setProperty('--gx', '50%'); glow.style.setProperty('--gy', '30%');
        glow.style.setProperty('--px', '0'); glow.style.setProperty('--py', '0'); glow.style.setProperty('--sy', '0px');
      }
    }
    function moveTo(x, y) { targetX = x; targetY = y; schedule(); }

    document.addEventListener('mousemove', (e) => moveTo(e.clientX, e.clientY), { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) moveTo(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    document.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) { moveTo(e.touches[0].clientX, e.touches[0].clientY); pulse(); }
    }, { passive: true });
    document.addEventListener('mousedown', (e) => { moveTo(e.clientX, e.clientY); pulse(); }, { passive: true });
    let scrollRaf = 0;
    window.addEventListener('scroll', () => {
      if (scrollRaf || calm()) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        glow.style.setProperty('--sy', Math.round(window.scrollY || 0) + 'px');
      });
    }, { passive: true });

    document.addEventListener('visibilitychange', sync);
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', sync);
      else if (mq.addListener) mq.addListener(sync);
    }
    sync();
  }

  /* ------------------------------------------------------------------ boot */

  let started = false;
  let cameraLost = false;

  function start(hotData) {
    if (started) return;
    started = true;

    loadPicks();
    wireForm();
    wireCapture();
    // Read before anything can clear it. A photo waiting in an input means nothing was lost.
    cameraLost = cameraClosedPage()
      && ![dom.cameraInput, dom.libraryInput, dom.filesInput].some((input) => input && input.files && input.files.length);
    watchCamera();

    // In-progress state: the host's hot-reload data when there is some, otherwise this tab's session storage.
    let restored = false;
    try { restored = restore(hotData); } catch (err) { restored = false; }
    if (!restored) {
      try { restore(lastSession()); } catch (err) { /* start fresh */ }
    }

    // On a weak signal a photo can be chosen before this script has arrived. Nothing heard that, but the photo is still in
    // its input: open on the scan step, whatever was restored, and take it at the end of this function.
    const early = [dom.cameraInput, dom.libraryInput, dom.filesInput].filter((input) => input && input.files && input.files.length);
    // index.html notes a tap on "Try a sample list" made before now.
    const boot = window.CorkBoot;
    const wantsSample = !!boot && boot.wantsSample() && !early.length;
    if (early.length || cameraLost || wantsSample) { ui.step = 1; ui.picksOpen = false; }

    if (dom.tipLink) {
      if (TIP_URL) { dom.tipLink.href = TIP_URL; dom.tipLink.hidden = false; }
      else dom.tipLink.hidden = true;
    }

    stepDots.forEach((dot) => dot.addEventListener('click', () => onStepClick(Number(dot.dataset.step))));
    dom.picksLink.addEventListener('click', openPicks);
    dom.toStep2.addEventListener('click', () => {
      if (!photos.length || pendingAdds) return;
      startRead();                               // begin reading the list while the viewer types the dish
      goToStep(2);
    });
    dom.backTo1.addEventListener('click', () => goToStep(1));
    dom.toStep3.addEventListener('click', () => { runPairing(); });

    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { persist(); return; }
      takeRunOuts(readStore('localStorage', LIST_KEY));      // a tab asleep in the background may have missed the event below
      renderSavedList();
    });
    window.addEventListener('storage', (e) => {
      if (e.key === LIST_KEY) { takeRunOuts(e.newValue); return; }
      if (e.key !== PICKS_KEY) return;           // picks changed in another tab
      if (e.newValue == null) picks = []; else loadPicks();
      syncPicksCount();
      if (ui.picksOpen) refreshPicks(); else syncSaveButtons();
    });

    startHistory();
    if (early.length || cameraLost || wantsSample) { ui.step = 1; ui.picksOpen = false; }
    // Opened on the scan step the photos are gone, so a list this tab had read would sit there unseen: offer it instead,
    // as on a fresh visit.
    const kept = loadList();                     // also clears out an expired list
    if (kept && read && ui.step === 1 && Number(kept.read.readAt) === read.readAt) { read = null; results = null; }
    offeringList = !!kept && !read;
    syncForm();
    syncPicksCount();
    renderPhotos();
    renderReadStatus();
    syncChrome();
    if (ui.picksOpen || ui.step === 3) renderStep3();

    early.forEach((input) => input.dispatchEvent(new Event('change')));
    if (cameraLost) showCameraNote();
    if (boot) boot.ready();
    if (wantsSample) addSample();

    initGlow();
    checkAI();
  }

  const hot = window.claude && window.claude.hot;
  try { if (hot && typeof hot.snapshot === 'function') hot.snapshot(snapshot); } catch (err) { /* no hot reload here */ }
  if (hot && typeof hot.ready === 'function') {
    try { hot.ready((data) => start(data || hot.data || {})); } catch (err) { start({}); }
    setTimeout(() => start(hot.data || {}), 1500);   // never leave the page dead if the host does not answer
  } else {
    start((hot && hot.data) || {});
  }
})();
