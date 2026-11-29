/* Google Drive sign-in expired → sync again, on every dashboard.
   A Google sign-in lasts about an hour. When it has run out (or is missing), a full-screen window asks the
   person to sync again: "Sync again" signs in to Google in a pop-up on this same page (nothing typed is
   lost), then uploads everything saved on this computer that is not in the hospital's Google Drive folder
   yet and brings in everyone else's changes. Only when there is no internet can it be put off, for ten
   minutes at a time — work keeps being saved on this computer meanwhile.
   Procurement, Stores, Assets on Order (procurement/core.js: Proc.sync) and the Fixed Asset Register
   (index.html: handleGoogleAuthCallback / mphCloudCatchUp) both use it, and so does Location Records
   opened on its own (locations-sync.js). */
(function () {
  'use strict';
  if (window.top !== window) return;
  var CLIENT_ID = '438550085155-noiuiem0qtikha3l6ssup2r41qidfuo4.apps.googleusercontent.com';
  var SCOPE = 'https://www.googleapis.com/auth/drive';
  var SNOOZE = 'mphDriveResyncSnooze';
  var state = { open: false, busy: false, client: null };

  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sread(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function signedIn() { try { var s = JSON.parse(sread('mphPortalSession') || read('mphPortalSession') || 'null'); return !!(s && s.exp > Date.now()); } catch (e) { return false; } }
  /** A Google sign-in that is still good for at least another minute (localStorage: ms; this tab: ISO). */
  function tokenValid() {
    var soon = Date.now() + 60000;
    var t = read('assetDashboardGoogleAccessToken'), e = parseInt(read('assetDashboardGoogleTokenExpiry') || '0', 10);
    if (t && e > soon) return true;
    var st = sread('assetDashboardGoogleAccessToken'), se = sread('assetDashboardGoogleTokenExpiry');
    if (st && se && new Date(se).getTime() > soon) return true;
    return false;
  }
  function isRegister() { return typeof window.handleGoogleAuthCallback === 'function' && typeof window.mphCloudCatchUp === 'function'; }
  function isProc() { return !!(window.Proc && window.Proc.sync); }
  /** Changes on this computer that have not reached Google Drive yet. */
  function waiting() {
    var p = parseInt(read('procSyncPending') || '0', 10);
    var reg = read('assetDashboardUploadPending') === '1' || (isRegister() && typeof window.dataIsDirty !== 'undefined' && window.dataIsDirty);
    try { if (isRegister() && typeof dataIsDirty !== 'undefined' && dataIsDirty) reg = true; } catch (e) { /* ignore */ }
    if (read('hospitalLocationRecordsDirty') === '1') reg = true;   // Location Records changes
    return { since: p || 0, any: !!(p || reg) };
  }
  function ago(ts) { var s = (Date.now() - ts) / 1000; if (s < 90) return 'a moment ago'; if (s < 3600) return Math.round(s / 60) + ' minutes ago'; if (s < 86400) return Math.round(s / 3600) + ' hours ago'; return Math.round(s / 86400) + ' days ago'; }

  function loadGoogle() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    return new Promise(function (res, rej) {
      var ex = document.querySelector('script[src*="accounts.google.com/gsi/client"]');
      var tries = 0;
      var wait = function () { if (window.google && google.accounts && google.accounts.oauth2) return res(); if (++tries > 80) return rej(new Error('Google sign-in could not be loaded')); setTimeout(wait, 125); };
      if (!ex) { var s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onerror = function () { rej(new Error('Google sign-in could not be loaded')); }; document.head.appendChild(s); }
      wait();
    });
  }

  var css = document.createElement('style');
  css.textContent =
    '.mph-rs-scrim{position:fixed;inset:0;z-index:100200;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}' +
    '.mph-rs{width:min(460px,100%);background:#fff;color:#1f2937;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.35);padding:26px 24px 20px;font:15px/1.45 Inter,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center}' +
    '.mph-rs .ic{width:56px;height:56px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center;background:#fff4e5;font-size:28px}' +
    '.mph-rs h2{margin:0 0 8px;font-size:19px;font-weight:700}.mph-rs p{margin:0 0 10px;color:#4b5563;font-size:14px}.mph-rs .wait{background:#fff4e5;border:1px solid #f6c37a;color:#5c3b00;border-radius:10px;padding:9px 12px;font-size:13.5px;margin:12px 0}' +
    '.mph-rs .go{width:100%;margin-top:6px;padding:13px 16px;border:0;border-radius:10px;background:#1f7a4d;color:#fff;font:700 15px/1.2 inherit;cursor:pointer}.mph-rs .go:disabled{opacity:.6;cursor:wait}' +
    '.mph-rs .later{margin-top:12px;background:none;border:0;color:#6b7280;font:13px inherit;text-decoration:underline;cursor:pointer}.mph-rs .msg{min-height:20px;margin-top:10px;font-size:13.5px}.mph-rs .msg.err{color:#b42318}.mph-rs .msg.ok{color:#067647}' +
    '@media print{.mph-rs-scrim{display:none!important}}';

  function show() {
    if (state.open || tokenValid() || !signedIn()) return;
    var snooze = parseInt(read(SNOOZE) || '0', 10); if (snooze > Date.now()) return;
    state.open = true;
    if (!css.parentNode) document.head.appendChild(css);
    var w = waiting();
    var el = document.createElement('div'); el.className = 'mph-rs-scrim'; el.id = 'mphResync';
    el.innerHTML = '<div class="mph-rs" role="alertdialog" aria-modal="true" aria-labelledby="mphRsT">' +
      '<div class="ic">&#8635;</div><h2 id="mphRsT">Sync with Google Drive again</h2>' +
      '<p>Your Google sign-in has expired. Sign in again so this computer keeps sharing its records with everyone else.</p>' +
      (w.any ? '<div class="wait"><b>Changes waiting:</b> work saved on this computer' + (w.since ? ' since ' + ago(w.since) : '') + ' is not in Google Drive yet. It will be uploaded as soon as you sync.</div>' : '<p>Nothing is lost — your work is saved on this computer.</p>') +
      '<button class="go" type="button">Sync again</button><div class="msg" aria-live="polite"></div>' +
      '<button class="later" type="button" hidden>No internet — continue offline for 10 minutes</button></div>';
    document.body.appendChild(el);
    var go = el.querySelector('.go'), msg = el.querySelector('.msg'), later = el.querySelector('.later');
    var setMsg = function (t, k) { msg.textContent = t || ''; msg.className = 'msg ' + (k || ''); };
    var offline = function () { later.hidden = false; };
    if (!navigator.onLine) { setMsg('This computer is offline. Sync again when the internet is back.', 'err'); offline(); }
    // load Google sign-in now, so the button can open its pop-up straight away (browsers block pop-ups that are not a direct click)
    go.disabled = true; go.textContent = 'Loading Google sign-in…';
    loadGoogle().then(function () {
      state.client = google.accounts.oauth2.initTokenClient({ client_id: CLIENT_ID, scope: SCOPE, callback: onToken, error_callback: function (e) { state.busy = false; go.disabled = false; go.textContent = 'Sync again'; setMsg((e && e.type === 'popup_closed') ? 'The Google window was closed. Press Sync again.' : 'Google sign-in did not finish. Press Sync again.', 'err'); } });
      go.disabled = false; go.textContent = 'Sync again';
    }).catch(function (e) { go.disabled = false; go.textContent = 'Try again'; setMsg('Google sign-in could not be reached (' + e.message + '). Check the internet connection.', 'err'); offline(); go.onclick = function () { el.remove(); state.open = false; show(); }; });
    go.onclick = function () {
      if (!state.client) return;
      state.busy = true; go.disabled = true; go.textContent = 'Waiting for Google…'; setMsg('');
      try { state.client.requestAccessToken({ prompt: '' }); } catch (e) { state.busy = false; go.disabled = false; go.textContent = 'Sync again'; setMsg(e.message, 'err'); }
    };
    later.onclick = function () { try { localStorage.setItem(SNOOZE, String(Date.now() + 600000)); } catch (e) { /* ignore */ } close(); };
    function close() { el.remove(); state.open = false; }
    function onToken(r) {
      if (!r || r.error || !r.access_token) { state.busy = false; go.disabled = false; go.textContent = 'Sync again'; setMsg('Google sign-in did not finish' + (r && r.error ? ' (' + r.error + ')' : '') + '. Press Sync again.', 'err'); return; }
      var exp = Date.now() + Math.max(300, (r.expires_in || 3600) - 100) * 1000;
      try {
        localStorage.setItem('assetDashboardGoogleAccessToken', r.access_token); localStorage.setItem('assetDashboardGoogleTokenExpiry', String(exp));
        sessionStorage.setItem('assetDashboardGoogleAccessToken', r.access_token); sessionStorage.setItem('assetDashboardGoogleTokenExpiry', new Date(exp).toISOString());
        localStorage.removeItem(SNOOZE);
      } catch (e) { /* ignore */ }
      go.textContent = 'Syncing…'; setMsg('Uploading this computer’s changes and bringing in everyone else’s…');
      syncAll(r).then(function (res) {
        setMsg(res && res.error ? 'Signed in. ' + res.error : 'Synced — this computer and Google Drive now hold the same records.', res && res.error ? 'err' : 'ok');
        setTimeout(close, res && res.error ? 4000 : 1200);
      });
    }
  }

  /** After signing in again: upload what is waiting here, then bring in everyone else's changes. */
  function syncAll(tokenResponse) {
    try {
      if (isProc()) {
        var S = window.Proc.sync;
        if (!S.timer) S.start(); else if (!S.busy) S.run();
        return new Promise(function (res) {
          var t0 = Date.now();
          (function wait() { if (!S.busy && S.lastSync && S.lastSync >= t0 - 1000) return res({ error: S.state === 'err' ? (S.lastError || 'Drive sync problem') : '' }); if (Date.now() - t0 > 45000) return res({ error: 'Sync is taking long — it carries on in the background.' }); setTimeout(wait, 400); })();
        });
      }
      if (window.MPHLocationsSync) {   // Location Records page on its own
        return window.MPHLocationsSync.run().then(function () { var s = window.MPHLocationsSync.state(); return { error: s === 'err' ? 'Drive sync problem — your changes are kept on this computer and retried.' : '' }; });
      }
      if (isRegister()) {
        window._mphCatchUpAfterSignIn = true;
        try { if (typeof dataIsDirty !== 'undefined' && (read('assetDashboardUploadPending') === '1')) dataIsDirty = true; } catch (e) { /* ignore */ }
        window.handleGoogleAuthCallback({ access_token: tokenResponse.access_token, expires_in: tokenResponse.expires_in || 3600 });
        return new Promise(function (res) { setTimeout(function () { res({}); }, 4000); });
      }
    } catch (e) { return Promise.resolve({ error: e.message }); }
    return Promise.resolve({});
  }

  function check() { if (!tokenValid() && signedIn()) show(); }
  window.MPHDriveResync = { show: show, check: check, tokenValid: tokenValid };
  function start() { setTimeout(check, 2500); setInterval(check, 30000); window.addEventListener('online', function () { try { localStorage.removeItem(SNOOZE); } catch (e) { /* ignore */ } check(); }); document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
