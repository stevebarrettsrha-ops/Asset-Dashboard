/* Location Records on its own (locations.html opened from the portal, not inside the register):
   keeps this computer's location records combined with the hospital's Google Drive copy
   (ASSET_DASHBOARD_BACKUP.json, the same file the Fixed Asset Register uses).

   - Brings in other computers' departments, rooms, items, transfers and deletions (combined, never replaced).
   - Sends this computer's changes up a few seconds after each save, and checks every minute.
   - Only the location parts of the file are written; the register's assets and everything else
     in the file are kept exactly as they are on Drive.
   - Before writing it checks that nobody else saved the file since it was read; if they did, their
     copy is combined first.
   Inside the register (?embedded=1) the register does all of this, so this file does nothing there. */
(function () {
  'use strict';
  var embedded = false;
  try { embedded = new URLSearchParams(location.search).get('embedded') === '1'; } catch (e) { /* ignore */ }
  if (embedded) return;

  var FILE = '1aA8SuU2i1biATizNn2bgs1gl4kGgEMg9';
  var FILES = 'https://www.googleapis.com/drive/v3/files/' + FILE;
  var UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files/' + FILE + '?uploadType=media';
  var DIRTY = 'hospitalLocationRecordsDirty';
  var S = { busy: false, again: false, waiters: [], state: 'off', lastSync: 0, lastError: '', timer: null, soon: null };

  function token() {
    try {
      var t = localStorage.getItem('assetDashboardGoogleAccessToken'), e = parseInt(localStorage.getItem('assetDashboardGoogleTokenExpiry') || '0', 10);
      if (t && e > Date.now() + 30000) return t;
      t = sessionStorage.getItem('assetDashboardGoogleAccessToken');
      var se = Date.parse(sessionStorage.getItem('assetDashboardGoogleTokenExpiry') || '') || 0;
      if (t && se > Date.now() + 30000) return t;
    } catch (x) { /* ignore */ }
    return '';
  }
  function viewOnly() { return !!(window.MPHViewOnly && window.MPHViewOnly.on); }
  function dirty() { try { return localStorage.getItem(DIRTY) === '1'; } catch (e) { return false; } }

  async function api(url, opts) {
    var t = token(); if (!t) throw new Error('signed_out');
    opts = opts || {}; opts.headers = Object.assign({ Authorization: 'Bearer ' + t }, opts.headers || {});
    var r = await fetch(url, opts);
    if (r.status === 401) {
      try { localStorage.removeItem('assetDashboardGoogleAccessToken'); localStorage.removeItem('assetDashboardGoogleTokenExpiry'); sessionStorage.removeItem('assetDashboardGoogleAccessToken'); } catch (e) { /* ignore */ }
      if (window.MPHDriveResync) setTimeout(function () { window.MPHDriveResync.show(); }, 0);
      throw new Error('signed_out');
    }
    if (!r.ok) throw new Error('Google Drive error ' + r.status);
    return r;
  }
  async function modifiedTime() { return ((await (await api(FILES + '?fields=modifiedTime&supportsAllDrives=true')).json()) || {}).modifiedTime || ''; }
  async function download() {
    var text = await (await api(FILES + '?alt=media')).text(), cloud = null;
    try { cloud = JSON.parse(text); } catch (e) { cloud = null; }
    // Never write over a copy we could not read: it holds every computer's work.
    if (!cloud || typeof cloud !== 'object' || !cloud.data || !Array.isArray(cloud.data.assets)) throw new Error('The Google Drive copy could not be read, so nothing was uploaded over it');
    return cloud;
  }

  /** Combine the Drive copy's location parts into this computer's. Returns true when something new arrived. */
  function mergeIn(cloud) {
    var d = cloud.data, changed = false;
    if (d.locationTombstones && window.mphMergeLocationTombstones) { try { window.mphMergeLocationTombstones(d.locationTombstones); } catch (e) { console.warn('[Locations sync] deletions', e); } }
    if (d.locationMoves && window.mphMergeLocationMoves) { try { window.mphMergeLocationMoves(d.locationMoves); } catch (e) { console.warn('[Locations sync] transfers', e); } }
    // which register changes other computers have applied (dropped from this computer's list)
    if (window.mphTakeIncomingRegisterOps) { try { window.mphTakeIncomingRegisterOps(d.locationRegisterOps, d.locationRegisterOpsDone, false); } catch (e) { console.warn('[Locations sync] register changes', e); } }
    if (d.locationRecords && Array.isArray(d.locationRecords.departments) && window.mphMergeLocationRecords) {
      var local = (window.mphGetLocationRecordsAny && window.mphGetLocationRecordsAny()) || { departments: [] };
      if (!Array.isArray(local.departments)) local = { departments: [] };
      var res = window.mphMergeLocationRecords(local, d.locationRecords);
      if (res && res.changed) {
        window.mphSaveLocationRecords(res.merged); changed = true;
        // the open page re-reads the records (its own "reload" message)
        try { window.postMessage({ type: 'mph-location-records-reload' }, location.origin); } catch (e) { /* ignore */ }
      }
    }
    return changed;
  }

  function payloadFrom(cloud) {
    var out = JSON.parse(JSON.stringify(cloud));   // everything else in the file stays as it is on Drive
    out.timestamp = new Date().toISOString();
    out.data.locationRecords = window.mphGetLocationRecordsAny();
    if (window.mphGetLocationTombstones) out.data.locationTombstones = window.mphGetLocationTombstones();
    if (window.mphGetLocationMoves) out.data.locationMoves = window.mphGetLocationMoves();
    // register changes made here (new assets, codes, deletions) wait in the file for a register computer to apply
    if (window.mphRegisterOpsForUpload) {
      var o = window.mphRegisterOpsForUpload(cloud.data.locationRegisterOps, cloud.data.locationRegisterOpsDone);
      out.data.locationRegisterOps = o.pending; out.data.locationRegisterOpsDone = o.done;
    }
    return out;
  }

  function setState(s, msg) { S.state = s; S.lastError = msg || ''; paint(); }
  function flush() { var w = S.waiters; S.waiters = []; w.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } }); }

  async function run() {
    if (S.busy) { S.again = true; return new Promise(function (res) { S.waiters.push(res); }); }
    if (!token()) { setState('off'); flush(); return; }
    S.busy = true; setState('busy');
    var startedAt = new Date().toISOString();
    try {
      var mt = await modifiedTime();
      var cloud = await download();
      mergeIn(cloud);
      var q = (window.mphGetRegisterQueue && window.mphGetRegisterQueue()) || [];
      var inFile = {}; (cloud.data.locationRegisterOps || []).forEach(function (o) { if (o && o.opId) inFile[o.opId] = 1; });
      var opsToSend = q.some(function (o) { return o && (!o.opId || !inFile[o.opId]); });
      if (!viewOnly() && (dirty() || opsToSend)) {
        if (window.mphRefreshLocationRecords) { try { await window.mphRefreshLocationRecords(); } catch (e) { /* ignore */ } }
        for (var tries = 0; tries < 4; tries++) {
          var body = JSON.stringify(payloadFrom(cloud));
          var now = await modifiedTime();
          if (now && mt && now !== mt) { cloud = await download(); mt = now; mergeIn(cloud); continue; }   // someone saved meanwhile: theirs first
          await api(UPLOAD, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: new Blob([body], { type: 'application/json' }) });
          // Done, unless another change was saved on this computer while we were uploading.
          var rec = window.mphGetLocationRecordsAny && window.mphGetLocationRecordsAny();
          if (!(rec && rec.lastModified && rec.lastModified > startedAt)) { try { localStorage.removeItem(DIRTY); } catch (e) { /* ignore */ } }
          // the register on this computer has nothing new to bring in from this upload
          break;
        }
      }
      S.lastSync = Date.now(); setState('on');
    } catch (e) {
      if (e.message === 'signed_out') setState('off');
      else { console.warn('[Locations sync]', e.message); setState('err', e.message); }
    } finally {
      S.busy = false;
      if (S.again && S.state === 'on') { S.again = false; run(); } else { S.again = false; flush(); }
    }
  }
  function soon() { clearTimeout(S.soon); S.soon = setTimeout(run, 3000); }

  /* ---- a small "Synced" chip in the page header ---- */
  function paint() {
    var el = document.getElementById('locSyncChip');
    if (!el) {
      var host = document.getElementById('navPortalBtn');
      if (!host || !host.parentNode) return;
      el = document.createElement('button'); el.type = 'button'; el.id = 'locSyncChip'; el.className = 'hbtn';
      el.onclick = function () { if (token()) run(); else if (window.MPHDriveResync) window.MPHDriveResync.show(); };
      host.parentNode.insertBefore(el, host);
    }
    var t = S.state === 'busy' ? '⟳ Syncing…'
      : S.state === 'on' ? (dirty() ? '⟳ Changes waiting' : '✓ Synced ' + new Date(S.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
      : S.state === 'err' ? '⚠ Not synced'
      : '⚠ Sign in to sync';
    el.textContent = t;
    el.title = S.state === 'err' ? S.lastError : S.state === 'off' ? 'Sign in to Google Drive to share location records with other computers' : 'Location records are shared with every computer through Google Drive. Click to sync now.';
  }

  function start() {
    paint();
    run();
    S.timer = setInterval(run, 60000);
    // each save on this page (it sets the "changes waiting" flag) goes up a few seconds later
    var last = dirty();
    setInterval(function () { var d = dirty(); if (d && !last) soon(); last = d; paint(); }, 1500);
    window.addEventListener('message', function (e) { if (e.origin === location.origin && e.data && e.data.type === 'mph-location-records-saved') soon(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') run();
      else if (dirty() && token() && !S.busy) run();
    });
    window.addEventListener('online', run);
  }

  window.MPHLocationsSync = { run: run, state: function () { return S.state; } };
  if (window.mphLocationStoreReady && typeof window.mphLocationStoreReady.then === 'function') window.mphLocationStoreReady.then(start, start);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
