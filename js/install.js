/* Corkboard standalone: install the plain website on a phone or computer.
 * Does nothing inside Claude. It registers sw.js and shows a small hint in the footer.
 */
(function () {
  'use strict';

  var host = window.location.hostname;
  var secure = window.location.protocol === 'https:' || host === 'localhost' || host === '127.0.0.1';
  if (window.CorkStandalone !== true || !secure) return;

  if ('serviceWorker' in navigator) {
    var register = function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* the site works without it */ });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register);
  }

  var STORE = 'corkboard_install_hint';
  var box = document.getElementById('installHint');
  var text = document.getElementById('installText');
  var button = document.getElementById('installBtn');
  var dismiss = document.getElementById('installDismiss');
  if (!box || !text || !button || !dismiss) return;

  function installed() {
    return window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  function dismissed() {
    try { return window.localStorage.getItem(STORE) === 'dismissed'; } catch (e) { return false; }
  }
  if (installed()) return;

  var promptEvent = null;

  dismiss.addEventListener('click', function () {
    box.hidden = true;
    try { window.localStorage.setItem(STORE, 'dismissed'); } catch (e) { /* hidden for this visit only */ }
  });

  button.addEventListener('click', function () {
    var event = promptEvent;
    if (!event) return;
    promptEvent = null;               // a prompt can only be used once
    box.hidden = true;
    event.prompt();
  });

  window.addEventListener('beforeinstallprompt', function (event) {
    if (dismissed() || installed()) return;
    event.preventDefault();
    promptEvent = event;
    text.textContent = 'Install Corkboard to open it like any other app.';
    button.hidden = false;
    box.hidden = false;
  });

  window.addEventListener('appinstalled', function () {
    promptEvent = null;
    box.hidden = true;
  });

  // iPhone and iPad Safari have no install prompt, so say where the menu item is.
  // Since iOS 26 Safari's default layout keeps Share behind the three dots button.
  // iPadOS reports itself as a Mac, hence the touch check. Other iOS browsers and in-app views are left out.
  var ua = window.navigator.userAgent;
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && window.navigator.maxTouchPoints > 1);
  var safari = /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  if (ios && safari && !dismissed()) {
    text.textContent = 'Add Corkboard to your home screen: tap Share, then Add to Home Screen. If you cannot see Share, tap the three dots first.';
    box.hidden = false;
  }
})();
