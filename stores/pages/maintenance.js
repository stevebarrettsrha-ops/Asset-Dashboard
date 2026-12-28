/* General Stores — Maintenance Department Inventory (its own store, kept apart from the General Store).
   #/maintenance               Stock in the maintenance store: add, edit, remove items; receive stock; issue to a job.
   #/maintenance?tab=record    The running record: every item received, issued and adjusted, with the balance after.
   #/maintenance?tab=vouchers  Maintenance Issue Vouchers (MIV-0001…): open one to print, correct or record who received it.
   #/maintenance?tab=reports   The store's own reports on the letterhead (stock on hand, issues, usage, movements, count sheet).

   Items carry maintenance: true and codes MNT-001…; vouchers carry maintenance: true. The general store's
   inventory, dashboard, issue lists, counts and reports leave them out (Proc.storesC.isMaint / genMoves / genIssue).
   Every quantity change is a stock movement, so the record and the balances always agree and sync like the rest. */
(function () {
  'use strict';
  const { util, ui, store, domain, router } = Proc;
  const esc = util.esc;
  const C = Proc.storesC;
  const GROUPS = ['Electrical', 'Plumbing', 'Carpentry & Hardware', 'Painting', 'Air Conditioning & Refrigeration', 'Mechanical', 'Building Materials', 'Lubricants & Fuel', 'Tools', 'Safety Gear', 'General'];
  const TABS = [['stock', 'Stock', 'box'], ['record', 'Running record', 'list'], ['vouchers', 'Issue vouchers', 'clipboard'], ['reports', 'Reports', 'printer']];
  const CSS = '.mn-lvl{height:6px;border-radius:99px;background:var(--surface-3);overflow:hidden;margin-top:6px;max-width:140px}.mn-lvl i{display:block;height:100%;border-radius:99px;background:var(--primary)}' +
    '.mn-lvl.low i{background:var(--warning)}.mn-lvl.out i{background:var(--danger)}.mn-in{color:var(--success);font-weight:600}.mn-out{color:var(--warning);font-weight:600}.mn-adj{color:var(--text-2);font-weight:600}' +
    '.mn-lines td{vertical-align:middle}.mn-lines input.input{height:34px}.mn-q{font-variant-numeric:tabular-nums}';

  const isM = i => !!(i && i.maintenance && i.status !== 'Inactive');
  const items = () => store.list('stockItems').filter(isM).sort((a, b) => a.name.localeCompare(b.name));
  const allIds = () => new Set(store.list('stockItems').filter(i => i.maintenance).map(i => i.id));
  const moves = () => { const ids = allIds(); return store.filter('stockMoves', m => ids.has(m.itemId)); };
  const vouchers = () => store.filter('stockIssues', s => s.maintenance);
  const groupOf = i => i.maintGroup || 'General';
  const q2 = n => util.round2(util.num(n));
  const qtyFmt = n => { const v = q2(n); return Number.isInteger(v) ? util.int(v) : String(v); };
  const month = () => util.today().slice(0, 7);
  const viewOnly = () => !!(window.MPHViewOnly && window.MPHViewOnly.on);
  const kindOf = m => m.type === 'Issue' ? (m.qty < 0 ? 'Issued' : 'Returned') : (m.type === 'Receipt' || m.type === 'Opening') ? 'Received' : 'Adjusted';
  function stateOf(i) {
    const on = util.num(i.onHand), ro = util.num(i.reorderLevel);
    return on <= 0 ? { label: 'Out of stock', tone: 'danger', cls: 'out' } : ro && on <= ro ? { label: 'Low', tone: 'warning', cls: 'low' } : { label: 'In stock', tone: 'success', cls: '' };
  }
  function levelBar(i) {
    const on = util.num(i.onHand), ro = util.num(i.reorderLevel), cap = Math.max(util.num(i.maxLevel), ro * 3, on, 1);
    return '<div class="mn-lvl ' + stateOf(i).cls + '"><i style="width:' + Math.min(100, on / cap * 100) + '%"></i></div>';
  }
  const itemLabel = i => i.code + ' — ' + i.name;
  function itemsDatalist(list) {
    let dl = document.getElementById('dl-mnt-items'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'dl-mnt-items'; document.body.appendChild(dl); }
    dl.innerHTML = (list || items()).map(i => '<option value="' + esc(itemLabel(i)) + '">' + esc(qtyFmt(i.onHand) + ' ' + (i.unit || '') + ' in store') + '</option>').join('');
    return 'dl-mnt-items';
  }
  function resolveItem(text) {
    const t = String(text || '').trim(); if (!t) return null;
    const code = t.split(' — ')[0].trim().toLowerCase();
    return items().find(i => (i.code || '').toLowerCase() === code) || items().find(i => i.name.toLowerCase() === t.toLowerCase()) || null;
  }
  /** Departments / work areas the store issues to: the hospital's department list plus any used before. */
  function areasDatalist() {
    const sel = document.createElement('select'); try { C.deptSelect(sel, ''); } catch (e) { /* ignore */ }
    const set = new Set(Array.from(sel.options).map(o => o.value).filter(Boolean));
    ['Maintenance Workshop', 'Grounds', 'Building — General'].forEach(x => set.add(x));
    vouchers().forEach(s => { if (s.department) set.add(s.department); });
    let dl = document.getElementById('dl-mnt-areas'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'dl-mnt-areas'; document.body.appendChild(dl); }
    dl.innerHTML = Array.from(set).sort().map(d => '<option value="' + esc(d) + '">').join('');
    return 'dl-mnt-areas';
  }
  /** Balance of an item at the end of a date, from its movements. */
  function balanceAt(itemId, date, all) {
    const ms = (all || moves()).filter(m => m.itemId === itemId);
    if (!ms.length) { const it = store.get('stockItems', itemId); return it && (it.createdAt || '').slice(0, 10) <= date ? util.num(it.onHand) : 0; }
    return q2(util.sum(ms.filter(m => (m.date || '') <= date), m => m.qty));
  }
  function nextCode() {
    const counters = store.db.settings.counters = store.db.settings.counters || {};
    const top = Math.max(0, ...store.list('stockItems').map(x => { const m = /^MNT-(\d+)$/.exec(x.code || ''); return m ? +m[1] : 0; }));
    if (util.num(counters.mnt) < top) counters.mnt = top;
    return 'MNT-' + String(store.next('mnt')).padStart(3, '0');
  }
  function nextVoucher() {
    const counters = store.db.settings.counters = store.db.settings.counters || {};
    const top = Math.max(0, ...store.list('stockIssues').map(x => { const m = /^MIV-(\d+)$/.exec(x.number || ''); return m ? +m[1] : 0; }));
    if (util.num(counters.miv) < top) counters.miv = top;
    return 'MIV-' + String(store.next('miv')).padStart(4, '0');
  }

  /* ================================================================ PAGE */
  function render(el) {
    C.css('css-mnt', CSS);
    const q = router.parse().query || {};
    const tab = TABS.some(t => t[0] === q.tab) ? q.tab : 'stock';
    const list = items(), ms = moves(), mk = month();
    const issM = ms.filter(m => m.type === 'Issue' && util.monthKey(m.date) === mk);
    const rcvM = ms.filter(m => m.type === 'Receipt' && m.qty > 0 && util.monthKey(m.date) === mk);
    const vM = vouchers().filter(s => util.monthKey(s.issuedAt || s.date) === mk && (s.status === 'Issued' || s.status === 'Part issued'));
    const low = list.filter(i => stateOf(i).cls);
    const value = util.sum(list, i => util.num(i.onHand) * util.num(i.avgCost));
    el.innerHTML = ui.pageHead({ title: 'Maintenance Department Inventory', sub: 'The maintenance store, kept separate from the General Store — its own stock, issues to jobs, running record and reports.',
      actions: '<button class="btn" data-a="add">' + ui.icon('plus', 'sm') + 'Add item</button><button class="btn" data-a="receive">' + ui.icon('truck', 'sm') + 'Receive stock</button><button class="btn primary" data-a="issue">' + ui.icon('arrow-up-right', 'sm') + 'Issue items</button>' }) +
      '<div class="grid c4 mb-3">' +
      ui.kpi({ label: 'Items in store', icon: 'box', value: util.int(list.length), meta: util.money(value) + ' in stock' }) +
      ui.kpi({ label: 'Issued this month', icon: 'arrow-up-right', value: util.money(Math.abs(util.sum(issM, m => util.num(m.value)))), meta: util.int(vM.length) + ' ' + util.plural(vM.length, 'voucher'), href: '#/maintenance?tab=vouchers' }) +
      ui.kpi({ label: 'Received this month', icon: 'truck', value: util.money(util.sum(rcvM, m => util.num(m.value))), meta: util.int(rcvM.length) + ' ' + util.plural(rcvM.length, 'receipt') }) +
      ui.kpi({ label: 'Low or out', icon: 'alert', tone: low.length ? 'warn' : 'ok', value: util.int(low.length), meta: low.length ? low.slice(0, 2).map(i => i.name).join(', ') : 'Set reorder levels to be warned' }) + '</div>' +
      '<div class="card"><div class="tabs">' + TABS.map(t => '<button class="' + (t[0] === tab ? 'on' : '') + '" data-tab="' + t[0] + '">' + ui.icon(t[2], 'sm') + t[1] + '</button>').join('') + '</div><div id="mnBody"></div></div>';
    el.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { location.hash = '#/maintenance' + (b.dataset.tab === 'stock' ? '' : '?tab=' + b.dataset.tab); });
    el.querySelectorAll('.page-head [data-a]').forEach(b => b.onclick = () => ({ add: () => addItem(), receive: () => receive(), issue: () => issue() })[b.dataset.a]());
    const body = el.querySelector('#mnBody');
    ({ stock: renderStock, record: renderRecord, vouchers: renderVouchers, reports: renderReports })[tab](body);
  }

  function renderStock(body) {
    const list = items(); const mk = month();
    const issM = moves().filter(m => m.type === 'Issue' && util.monthKey(m.date) === mk);
    const used = id => -util.sum(issM.filter(m => m.itemId === id), m => m.qty);
    body.innerHTML = '<div class="card-b" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;padding-bottom:0">' +
      '<button class="btn sm" data-b="count">' + ui.icon('clipboard', 'sm') + 'Stock count</button><button class="btn sm" data-b="bring">' + ui.icon('merge', 'sm') + 'Bring in items from the General Store</button>' +
      '<button class="btn sm" data-b="xls">' + ui.icon('download', 'sm') + 'Excel</button></div><div id="mnT"></div>';
    const t = ui.table(body.querySelector('#mnT'), {
      rows: list, pageSize: 25, placeholder: 'Search maintenance items…', initialSort: { key: 'name', dir: 1 },
      search: i => [i.name, i.code, groupOf(i), i.location, (i.aliases || []).join(' ')].join(' '),
      filters: [{ key: 'g', label: 'All groups', options: GROUPS.filter(g => list.some(i => groupOf(i) === g)), test: (i, v) => groupOf(i) === v },
        { key: 'st', label: 'Any level', options: ['Out of stock', 'Low', 'In stock'], test: (i, v) => stateOf(i).label === v }],
      onRow: i => router.go('inventory/' + i.id),
      columns: [
        { key: 'name', label: 'Item', render: i => '<div class="t-title">' + esc(i.name) + '</div><div class="t-sub">' + esc([i.code, groupOf(i), i.location].filter(Boolean).join(' · ')) + '</div>' },
        { key: 'onHand', label: 'In store', cls: 'num', render: i => '<span class="strong mn-q">' + qtyFmt(i.onHand) + ' ' + esc(i.unit || '') + '</span>' + levelBar(i), sort: i => util.num(i.onHand) },
        { key: 'ro', label: 'Reorder at', cls: 'num', render: i => util.num(i.reorderLevel) ? qtyFmt(i.reorderLevel) : '<span class="muted">—</span>', sort: i => util.num(i.reorderLevel) },
        { key: 'used', label: 'Issued this month', cls: 'num', render: i => used(i.id) ? qtyFmt(used(i.id)) : '<span class="muted">—</span>', sort: i => used(i.id) },
        { key: 'value', label: 'Value', cls: 'num', render: i => util.money(util.num(i.onHand) * util.num(i.avgCost)), sort: i => util.num(i.onHand) * util.num(i.avgCost) },
        { key: 'x', label: '', sort: false, cls: 'actions', render: i => '<button class="btn xs" data-rcv="' + i.id + '" title="Receive">' + ui.icon('truck', 'sm') + '</button> <button class="btn xs primary" data-iss="' + i.id + '"' + (util.num(i.onHand) > 0 ? '' : ' disabled') + '>' + ui.icon('arrow-up-right', 'sm') + 'Issue</button> <button class="btn xs icon" data-m="' + i.id + '" title="More">' + ui.icon('more', 'sm') + '</button>' }
      ],
      bind: tb => {
        tb.querySelectorAll('[data-rcv]').forEach(b => b.onclick = e => { e.stopPropagation(); receive(b.dataset.rcv); });
        tb.querySelectorAll('[data-iss]').forEach(b => b.onclick = e => { e.stopPropagation(); issue(b.dataset.iss); });
        tb.querySelectorAll('[data-m]').forEach(b => b.onclick = e => { e.stopPropagation(); const id = b.dataset.m; ui.menu(e.currentTarget, [
          { label: 'Edit item', icon: 'edit', onClick: () => editItem(id) },
          { label: 'Adjust stock', icon: 'refresh', onClick: async () => { if (Proc.inventory && await Proc.inventory.adjust(id)) router.refresh(); } },
          { label: 'Stock card', icon: 'list', onClick: () => router.go('inventory/' + id) },
          { sep: true }, { label: 'Remove from the store', icon: 'trash', danger: true, onClick: () => removeItem(id) }]); });
      },
      empty: ui.empty('wrench', 'No maintenance items yet', 'Add the items the maintenance store keeps (bulbs, pipes, paint, tools…), or bring them in from the General Store.', '<button class="btn primary" onclick="Proc.maintenance.addItem()">' + ui.icon('plus', 'sm') + 'Add item</button>')
    });
    body.querySelector('[data-b=count]').onclick = () => stockCount();
    body.querySelector('[data-b=bring]').onclick = () => bringIn();
    body.querySelector('[data-b=xls]').onclick = () => C.excel([{ name: 'Maintenance stock', cols: [10, 36, 22, 16, 8, 10, 10, 12, 14], rows: t.visible().map(i => ({ Code: i.code, Item: i.name, Group: groupOf(i), Location: i.location || '', Unit: i.unit || '', 'In store': q2(i.onHand), 'Reorder at': util.num(i.reorderLevel), 'Unit cost': util.round2(i.avgCost), Value: util.round2(util.num(i.onHand) * util.num(i.avgCost)) })) }], 'Maintenance stock ' + util.today() + '.xlsx');
  }

  function recordRows() {
    return moves().slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  }
  function renderRecord(body) {
    const rows = recordRows();
    const iss = id => id ? store.get('stockIssues', id) : null;
    body.innerHTML = '<div class="card-b" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;align-items:center;padding-bottom:0"><div class="small muted">Every item received, issued and adjusted in the maintenance store, with the balance after each one.</div>' +
      '<div style="display:flex;gap:8px"><button class="btn sm" data-b="pdf">' + ui.icon('printer', 'sm') + 'PDF</button><button class="btn sm" data-b="xls">' + ui.icon('download', 'sm') + 'Excel</button></div></div><div id="mnR"></div>';
    const t = ui.table(body.querySelector('#mnR'), {
      rows, pageSize: 25, placeholder: 'Search item, voucher, job, person…', initialSort: { key: 'date', dir: -1 },
      search: m => { const s = iss(m.issueId); return [m.itemName, m.itemCode, m.department, m.ref, m.notes, m.by, s && s.workOrder, s && s.receivedBy, s && s.job].join(' '); },
      filters: [{ key: 'k', label: 'In, out and adjustments', options: ['Received', 'Issued', 'Returned', 'Adjusted'], test: (m, v) => kindOf(m) === v },
        { key: 'department', label: 'All areas', options: Array.from(new Set(rows.map(m => m.department).filter(Boolean))).sort() },
        { key: 'it', label: 'All items', options: items().map(i => ({ value: i.id, label: i.name })), test: (m, v) => m.itemId === v }],
      onRow: m => { if (m.issueId) router.go('issues/' + m.issueId); else router.go('inventory/' + m.itemId); },
      columns: [
        { key: 'date', label: 'Date', render: m => '<span class="nowrap">' + util.date(m.date) + '</span><div class="t-sub">' + esc(m.by || '') + '</div>' },
        { key: 'k', label: '', render: m => { const k = kindOf(m); return '<span class="' + (k === 'Issued' ? 'mn-out' : k === 'Adjusted' ? 'mn-adj' : 'mn-in') + '">' + esc(k) + '</span>' + (m.correction ? '<div class="t-sub">correction</div>' : ''); }, sort: m => kindOf(m) },
        { key: 'itemName', label: 'Item', render: m => '<div class="t-title">' + esc(m.itemName) + '</div><div class="t-sub">' + esc(m.itemCode || '') + '</div>' },
        { key: 'ref', label: 'Voucher / reference', render: m => { const s = iss(m.issueId); return esc(m.ref || '—') + (s && s.workOrder ? '<div class="t-sub">Job ' + esc(s.workOrder) + '</div>' : m.reason ? '<div class="t-sub">' + esc(m.reason) + '</div>' : ''); } },
        { key: 'department', label: 'Issued to / from', render: m => { const s = iss(m.issueId); return esc(m.department || (m.supplierId ? domain.supplierName(m.supplierId) : '') || m.supplierName || '—') + (s && s.receivedBy ? '<div class="t-sub">' + esc(s.receivedBy) + '</div>' : ''); } },
        { key: 'in', label: 'In', cls: 'num', render: m => m.qty > 0 ? '<span class="mn-q">' + qtyFmt(m.qty) + '</span>' : '', sort: m => m.qty > 0 ? m.qty : 0 },
        { key: 'out', label: 'Out', cls: 'num', render: m => m.qty < 0 ? '<span class="mn-q">' + qtyFmt(-m.qty) + '</span>' : '', sort: m => m.qty < 0 ? -m.qty : 0 },
        { key: 'balanceAfter', label: 'Balance', cls: 'num', render: m => '<span class="mn-q strong">' + qtyFmt(m.balanceAfter) + '</span> <span class="muted small">' + esc(m.unit || '') + '</span>' }
      ],
      empty: ui.empty('list', 'Nothing recorded yet', 'Receive stock or issue items and every movement is listed here.')
    });
    body.querySelector('[data-b=xls]').onclick = () => C.excel([{ name: 'Running record', cols: [11, 10, 10, 34, 12, 12, 26, 20, 8, 8, 10, 8, 30], rows: t.visible().map(m => { const s = iss(m.issueId); return { Date: m.date, Type: kindOf(m), Code: m.itemCode, Item: m.itemName, Reference: m.ref || '', 'Job / work order': (s && s.workOrder) || '', 'Issued to / from': m.department || (m.supplierId ? domain.supplierName(m.supplierId) : '') || m.supplierName || '', 'Received by': (s && s.receivedBy) || '', In: m.qty > 0 ? q2(m.qty) : '', Out: m.qty < 0 ? q2(-m.qty) : '', Balance: q2(m.balanceAfter), Unit: m.unit || '', Notes: m.notes || m.reason || '' }; }) }], 'Maintenance running record ' + util.today() + '.xlsx');
    body.querySelector('[data-b=pdf]').onclick = () => { try { Proc.reportPdf.generate('mnt-ledger', {}, 'open'); } catch (e) { ui.toast(e.message, 'error'); } };
  }

  function renderVouchers(body) {
    const list = vouchers().slice().sort((a, b) => (b.issuedAt || b.date || '').localeCompare(a.issuedAt || a.date || '') || (b.number || '').localeCompare(a.number || ''));
    const val = s => Math.abs(util.sum(store.filter('stockMoves', m => m.issueId === s.id), m => util.num(m.value)));
    body.innerHTML = '<div id="mnV"></div>';
    ui.table(body.querySelector('#mnV'), {
      rows: list, pageSize: 25, placeholder: 'Search voucher, area, job, person…', initialSort: { key: 'date', dir: -1 },
      search: s => [s.number, s.department, s.workOrder, s.job, s.receivedBy, s.issuedBy].concat((s.lines || []).map(l => l.itemName)).join(' '),
      filters: [{ key: 'department', label: 'All areas', options: Array.from(new Set(list.map(s => s.department).filter(Boolean))).sort() }],
      onRow: s => router.go('issues/' + s.id),
      columns: [
        { key: 'number', label: 'Voucher', render: s => '<div class="t-title">' + esc(s.number) + '</div><div class="t-sub">' + C.sivBadge(s.status) + '</div>' },
        { key: 'date', label: 'Issued', render: s => '<span class="nowrap">' + util.date(s.issuedAt || s.date) + '</span>', sort: s => s.issuedAt || s.date },
        { key: 'department', label: 'Issued to', render: s => esc(s.department || '—') + (s.job ? '<div class="t-sub">' + esc(s.job) + '</div>' : '') },
        { key: 'workOrder', label: 'Job / work order', render: s => esc(s.workOrder || '—') },
        { key: 'receivedBy', label: 'Received by', render: s => esc(s.receivedBy || '—') },
        { key: 'lines', label: 'Items', cls: 'num', render: s => util.int((s.lines || []).length), sort: s => (s.lines || []).length },
        { key: 'value', label: 'Value', cls: 'num', render: s => util.money(val(s)), sort: s => val(s) }
      ],
      empty: ui.empty('clipboard', 'No issue vouchers yet', 'Issue items to a job and the voucher is listed here, ready to print.')
    });
  }

  function renderReports(body) {
    body.innerHTML = '<div class="card-b" id="mnRep"></div>';
    Proc.reportPdf.render(body.querySelector('#mnRep'), { embedded: true, only: r => r.own === 'maintenance' });
  }

  /* ================================================================ ITEMS */
  function itemFields(it, isNew) {
    if (!document.getElementById('dl-units')) { try { ui.fillUnitList('dl-units', it.unit); } catch (e) { /* ignore */ } }
    const f = [
      { name: 'name', label: 'Item name', value: it.name || '', required: true, span: 's8', placeholder: 'e.g. LED tube 4 ft 18 W' },
      { name: 'code', label: 'Item code', value: it.code || '', span: 's4', placeholder: isNew ? 'Leave blank to number it (MNT-…)' : '' },
      { name: 'group', label: 'Group', type: 'select', options: GROUPS, value: groupOf(it), span: 's4' },
      { name: 'unit', label: 'Unit of issue', value: it.unit || 'each', list: 'dl-units', required: true, span: 's4', hint: 'Pick from the list or type your own' },
      { name: 'location', label: 'Bin / shelf', value: it.location || '', span: 's4', placeholder: 'e.g. Workshop shelf B2' },
      { name: 'reorderLevel', label: 'Reorder level', type: 'number', value: it.reorderLevel || 0, span: 's4', hint: 'Shown as “Low” at or below this' },
      { name: 'reorderQty', label: 'Reorder quantity', type: 'number', value: it.reorderQty || 0, span: 's4' },
      { name: 'aliases', label: 'Other names (comma separated)', value: (it.aliases || []).join(', '), span: 's4', hint: 'Names suppliers use — matches deliveries to this item' }
    ];
    if (isNew) f.push({ name: 'openQty', label: 'Quantity in store now', type: 'number', value: '', span: 's6', hint: 'Leave blank if none' }, { name: 'openCost', label: 'Unit cost (JMD)', type: 'number', step: '0.01', value: '', span: 's6' });
    f.push({ name: 'notes', label: 'Notes', type: 'textarea', rows: 2, value: it.notes || '' });
    return f;
  }
  async function addItem() {
    const v = await ui.form('Add maintenance item', itemFields({}, true), { ok: 'Add to the maintenance store', size: 'lg' });
    if (!v) return null;
    const name = String(v.name || '').trim();
    if (items().some(i => i.name.toLowerCase() === name.toLowerCase())) { ui.toast('“' + name + '” is already in the maintenance store.', 'warning'); return null; }
    if (v.code && store.find('stockItems', i => (i.code || '').toLowerCase() === v.code.trim().toLowerCase())) { ui.toast('Item code ' + v.code + ' is already used.', 'warning'); return null; }
    const it = store.upsert('stockItems', { code: (v.code || '').trim() || nextCode(), name, unit: String(v.unit || '').trim() || 'each', category: 'Maintenance', maintenance: true, maintGroup: v.group || 'General', location: v.location || '',
      reorderLevel: util.num(v.reorderLevel), reorderQty: util.num(v.reorderQty), maxLevel: 0, trackExpiry: false, aliases: v.aliases ? v.aliases.split(',').map(x => x.trim()).filter(Boolean) : [], notes: v.notes || '',
      onHand: 0, avgCost: 0, value: 0, batches: [], status: 'Active' });
    if (util.num(v.openQty) > 0) { try { domain.postStock({ itemId: it.id, type: 'Opening', qty: util.num(v.openQty), unitCost: util.num(v.openCost), ref: 'Opening balance', reason: 'Opening balance' }); } catch (e) { ui.toast(e.message, 'error'); } }
    Proc.audit('Maintenance Store', 'Added ' + it.code + ' — ' + it.name, it.id);
    ui.toast(it.name + ' added to the maintenance store'); router.refresh();
    return it;
  }
  async function editItem(id) {
    const it = store.get('stockItems', id); if (!it) return;
    const v = await ui.form('Edit ' + it.code, itemFields(it, false), { ok: 'Save', size: 'lg' });
    if (!v) return;
    if (v.code && v.code !== it.code && store.find('stockItems', i => i.id !== it.id && (i.code || '').toLowerCase() === v.code.toLowerCase())) return ui.toast('Item code ' + v.code + ' is already used.', 'warning');
    const unit = String(v.unit || '').trim() || it.unit || 'each';
    if (unit !== (it.unit || 'each') && util.num(it.onHand) > 0 && !(await ui.confirm('Change the unit from <b>' + esc(it.unit || 'each') + '</b> to <b>' + esc(unit) + '</b>?<br><br>The ' + qtyFmt(it.onHand) + ' in store will then read as <b>' + qtyFmt(it.onHand) + ' ' + esc(unit) + '</b>. If the count is different in the new unit, use <b>Adjust stock</b> afterwards (reason “Count correction”).', { ok: 'Change unit' }))) return;
    store.upsert('stockItems', { id, name: String(v.name).trim(), code: v.code || it.code, maintGroup: v.group, unit, location: v.location || '', reorderLevel: util.num(v.reorderLevel), reorderQty: util.num(v.reorderQty),
      aliases: v.aliases ? v.aliases.split(',').map(x => x.trim()).filter(Boolean) : [], notes: v.notes || '' });
    Proc.audit('Maintenance Store', 'Edited ' + it.code + ' — ' + v.name, id);
    ui.toast('Saved'); router.refresh();
  }
  async function removeItem(id) {
    const it = store.get('stockItems', id); if (!it) return;
    const has = store.filter('stockMoves', m => m.itemId === id).length > 0, on = util.num(it.onHand);
    if (!(await ui.confirm('Remove <b>' + esc(it.name) + '</b> from the maintenance store?' + (on > 0 ? '<br><br>The ' + qtyFmt(on) + ' ' + esc(it.unit || '') + ' still in store will be written off.' : '') + (has ? '<br><br>Its running record is kept.' : ''), { danger: true, ok: 'Remove' }))) return;
    try {
      if (on > 0) domain.postStock({ itemId: id, type: 'Write-off', qty: -on, reason: 'Removed from the maintenance store', ref: 'Removed', notes: 'Removed from the maintenance store' });
      if (has || on > 0) store.upsert('stockItems', { id, status: 'Inactive' }); else store.remove('stockItems', id);
    } catch (e) { return ui.toast(e.message, 'error'); }
    Proc.audit('Maintenance Store', 'Removed ' + it.code + ' — ' + it.name, id);
    ui.toast(it.name + ' removed'); router.refresh();
  }
  /** Move items the General Store already holds (with their stock and history) into the maintenance store. */
  function bringIn() {
    const gen = store.list('stockItems').filter(i => i.status !== 'Inactive' && !i.maintenance).sort((a, b) => a.name.localeCompare(b.name));
    if (!gen.length) return ui.toast('The General Store has no items to bring in.', 'info');
    const guess = i => /maint|electr|plumb|hardware|paint|tool|lumber|cement|bulb|lamp|pipe|valve|fuse|breaker|cable|wire|screw|nail|bolt|grease|oil|filter|belt/i.test([i.category, i.name].join(' '));
    ui.modal({
      title: 'Bring in items from the General Store', size: 'lg',
      body: '<p class="muted small mb-2">Tick the items that belong to the maintenance store. They move with their stock and history, and leave the General Store’s lists and reports. Likely maintenance items are listed first.</p>' +
        '<input class="input mb-2" data-s placeholder="Search…" style="width:100%"><div class="form-grid mb-2"><div class="field s6"><label>Group for these items</label><select name="group">' + ui.options(GROUPS, 'General') + '</select></div></div>' +
        '<div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="table compact"><tbody data-l>' +
        gen.slice().sort((a, b) => (guess(b) - guess(a)) || a.name.localeCompare(b.name)).map(i => '<tr data-n="' + esc((i.code + ' ' + i.name + ' ' + (i.category || '')).toLowerCase()) + '"><td style="width:30px"><input type="checkbox" data-id="' + i.id + '"></td><td><div class="t-title">' + esc(i.name) + '</div><div class="t-sub">' + esc([i.code, i.category].filter(Boolean).join(' · ')) + '</div></td><td class="num">' + qtyFmt(i.onHand) + ' ' + esc(i.unit || '') + '</td></tr>').join('') +
        '</tbody></table></div>',
      onOpen: m => { const s = m.querySelector('[data-s]'); s.oninput = () => { const t = s.value.trim().toLowerCase(); m.querySelectorAll('[data-l] tr').forEach(tr => { tr.hidden = !!t && tr.dataset.n.indexOf(t) < 0; }); }; },
      actions: [{ label: 'Cancel', kind: 'ghost' }, { label: 'Bring in', kind: 'primary', icon: 'check', onClick: (close, m) => {
        const ids = Array.from(m.querySelectorAll('[data-id]:checked')).map(x => x.dataset.id);
        if (!ids.length) { ui.toast('Tick at least one item.', 'warning'); return false; }
        const g = m.querySelector('[name=group]').value;
        store.batch(() => ids.forEach(id => store.upsert('stockItems', { id, maintenance: true, maintGroup: g, category: 'Maintenance' })));
        Proc.audit('Maintenance Store', ids.length + ' ' + util.plural(ids.length, 'item') + ' brought in from the General Store');
        ui.toast(ids.length + ' ' + util.plural(ids.length, 'item') + ' now in the maintenance store'); router.refresh();
      } }]
    });
  }

  /* ================================================================ RECEIVE */
  function receive(itemId) {
    if (!items().length) return ui.toast('Add the item to the maintenance store first.', 'warning');
    const dl = itemsDatalist(), pre = itemId ? store.get('stockItems', itemId) : null;
    const sups = store.list('suppliers').filter(s => s.status !== 'Inactive').map(s => s.name).sort();
    ui.modal({
      title: 'Receive stock — maintenance store', size: 'md',
      body: '<div class="form-grid">' +
        '<div class="field s12"><label>Item<span class="req">*</span></label><input name="item" list="' + dl + '" value="' + esc(pre ? itemLabel(pre) : '') + '" placeholder="Scan or type the item code or name" autocomplete="off"><div class="hint" data-h></div></div>' +
        '<div class="field s6"><label>Quantity received<span class="req">*</span></label><input name="qty" type="number" min="0" step="any"></div>' +
        '<div class="field s6"><label>Unit cost (JMD)</label><input name="cost" type="number" min="0" step="0.01" placeholder="Optional"></div>' +
        '<div class="field s6"><label>Date received</label><input name="date" type="date" value="' + util.today() + '"></div>' +
        '<div class="field s6"><label>Supplier</label><input name="supplier" list="mn-sups" placeholder="Supplier"><datalist id="mn-sups">' + sups.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist></div>' +
        '<div class="field s12"><label>PO / invoice / delivery note No.</label><input name="ref" placeholder="e.g. PO 1121515"></div>' +
        '<div class="field s12"><label>Notes</label><input name="notes"></div></div>',
      onOpen: m => { const inp = m.querySelector('[name=item]'), h = m.querySelector('[data-h]'); const show = () => { const it = resolveItem(inp.value); h.textContent = it ? 'In store now: ' + qtyFmt(it.onHand) + ' ' + (it.unit || '') + (util.num(it.avgCost) ? ' · average cost ' + util.money(it.avgCost) : '') : ''; }; inp.oninput = show; show(); },
      actions: [{ label: 'Cancel', kind: 'ghost' }, { label: 'Receive', kind: 'primary', icon: 'check', onClick: (close, m) => {
        const f = ui.formData(m.querySelector('.form-grid'));
        const it = resolveItem(f.item); if (!it) { ui.toast('Pick an item from the list.', 'warning'); return false; }
        const qty = util.num(f.qty); if (!(qty > 0)) { ui.toast('Enter the quantity received.', 'warning'); return false; }
        const sup = f.supplier ? store.find('suppliers', s => (s.name || '').toLowerCase() === f.supplier.trim().toLowerCase()) : null;
        try {
          domain.postStock({ itemId: it.id, type: 'Receipt', qty, unitCost: f.cost === '' || f.cost === undefined ? undefined : util.num(f.cost), date: f.date || util.today(), ref: f.ref || 'Received', supplierId: sup ? sup.id : undefined, supplierName: sup ? undefined : (f.supplier || undefined), notes: f.notes || ('Received into the maintenance store' + (f.supplier ? ' from ' + f.supplier : '')) });
        } catch (e) { ui.toast(e.message, 'error'); return false; }
        Proc.audit('Maintenance Store', 'Received ' + qty + ' ' + (it.unit || '') + ' ' + it.name + (f.ref ? ' — ' + f.ref : ''), it.id);
        ui.toast(qty + ' ' + (it.unit || '') + ' of ' + it.name + ' received'); setTimeout(() => router.refresh(), 0); return true;
      } }]
    });
  }

  /* ================================================================ ISSUE */
  function issue(itemId) {
    const stock = items().filter(i => util.num(i.onHand) > 0);
    if (!stock.length) return ui.toast('Nothing in the maintenance store to issue — receive stock first.', 'warning');
    const dl = itemsDatalist(stock), areas = areasDatalist(), off = domain.officer();
    const lines = [{ text: itemId && stock.some(i => i.id === itemId) ? itemLabel(store.get('stockItems', itemId)) : '', qty: '' }];
    ui.modal({
      title: 'Issue from the maintenance store', size: 'lg', sticky: true,
      body: '<div class="form-grid"><div class="field s6"><label>Issued to (department / area)<span class="req">*</span></label><input name="department" list="' + areas + '" placeholder="e.g. Male Medical Ward"></div>' +
        '<div class="field s6"><label>Job / work order No.</label><input name="workOrder" placeholder="e.g. WO-1043"></div>' +
        '<div class="field s12"><label>Job</label><input name="job" placeholder="e.g. Replace lights in the nurses’ station"></div>' +
        '<div class="field s4"><label>Received by (technician)<span class="req">*</span></label><input name="receivedBy" placeholder="Name"></div>' +
        '<div class="field s4"><label>Issued by</label><input name="issuedBy" value="' + esc(off.name) + '"></div>' +
        '<div class="field s4"><label>Date</label><input type="date" name="date" value="' + util.today() + '"></div></div>' +
        '<div class="table-wrap mt-2"><table class="table compact mn-lines"><thead><tr><th>Item</th><th class="num">In store</th><th class="num" style="width:140px">Issue</th><th></th></tr></thead><tbody data-l></tbody></table></div>' +
        '<button class="btn sm mt-2" data-add>' + ui.icon('plus', 'sm') + 'Another item</button>' +
        '<label class="check small mt-2" style="display:flex"><input type="checkbox" name="print" checked> Print the issue voucher</label>',
      onOpen: m => {
        const tb = m.querySelector('[data-l]');
        const draw = () => {
          tb.innerHTML = lines.map((l, k) => { const it = resolveItem(l.text);
            return '<tr data-k="' + k + '"><td><input class="input" data-f="text" list="' + dl + '" value="' + esc(l.text) + '" placeholder="Scan or type the item" autocomplete="off" style="width:100%"></td>' +
              '<td class="num mn-q">' + (it ? qtyFmt(it.onHand) + ' ' + esc(it.unit || '') : '—') + '</td>' +
              '<td class="num"><input class="input num" style="width:110px" type="number" min="0" step="any" data-f="qty" value="' + esc(l.qty) + '"></td>' +
              '<td class="actions">' + (lines.length > 1 ? '<button class="btn xs ghost icon" data-rm>' + ui.icon('x', 'sm') + '</button>' : '') + '</td></tr>'; }).join('');
          // picking an item only refreshes that row's "in store" figure (redrawing the rows while the box
          // is losing focus would throw away what was typed)
          const showStock = tr => { const it = resolveItem(lines[+tr.dataset.k].text); tr.children[1].innerHTML = it ? qtyFmt(it.onHand) + ' ' + esc(it.unit || '') : '—'; };
          tb.querySelectorAll('[data-f]').forEach(inp => { inp.oninput = () => { const tr = inp.closest('tr'); lines[+tr.dataset.k][inp.dataset.f] = inp.value; if (inp.dataset.f === 'text') showStock(tr); }; });
          tb.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { lines.splice(+b.closest('tr').dataset.k, 1); draw(); });
        };
        m.querySelector('[data-add]').onclick = () => { lines.push({ text: '', qty: '' }); draw(); const ins = tb.querySelectorAll('[data-f=text]'); ins[ins.length - 1].focus(); };
        draw();
      },
      actions: [{ label: 'Cancel', kind: 'ghost' }, { label: 'Issue', kind: 'primary', icon: 'arrow-up-right', onClick: (close, m) => {
        const f = ui.formData(m.querySelector('.form-grid')); const print = m.querySelector('[name=print]').checked;
        if (!String(f.department || '').trim()) { ui.toast('Enter the department or area the items are for.', 'warning'); return false; }
        if (!String(f.receivedBy || '').trim()) { ui.toast('Enter who received the items.', 'warning'); return false; }
        const want = []; const errs = [];
        lines.forEach(l => { if (!String(l.text || '').trim() && !util.num(l.qty)) return; const it = resolveItem(l.text); const q = util.num(l.qty);
          if (!it) errs.push('“' + l.text + '” is not in the maintenance store'); else if (!(q > 0)) errs.push('Enter the quantity for ' + it.name);
          else { const ex = want.find(w => w.it.id === it.id); if (ex) ex.q = q2(ex.q + q); else want.push({ it, q }); } });
        want.forEach(w => { if (w.q > util.num(w.it.onHand) + 1e-9) errs.push('Only ' + qtyFmt(w.it.onHand) + ' ' + (w.it.unit || '') + ' of ' + w.it.name + ' in store'); });
        if (errs.length) { ui.toast(errs.join(' · '), 'warning'); return false; }
        if (!want.length) { ui.toast('Add the items and quantities to issue.', 'warning'); return false; }
        const date = f.date || util.today(), dept = f.department.trim();
        let siv;
        try {
          store.batch(() => {
            siv = store.upsert('stockIssues', { number: nextVoucher(), maintenance: true, date, department: dept, workOrder: f.workOrder || '', job: f.job || '', requestedBy: f.receivedBy, receivedBy: f.receivedBy, priority: 'Normal', notes: f.job || 'Issued from the maintenance store', status: 'Issued',
              approvedBy: f.issuedBy || off.name, approvedAt: date, issuedBy: f.issuedBy || off.name, issuedAt: date,
              lines: want.map(w => ({ itemId: w.it.id, itemCode: w.it.code, itemName: w.it.name, unit: w.it.unit, qtyRequested: w.q, qtyApproved: w.q, qtyIssued: w.q, batches: [] })) });
            const lns = siv.lines.map(ln => { const mv = domain.postStock({ itemId: ln.itemId, type: 'Issue', qty: -ln.qtyIssued, date, department: dept, issueId: siv.id, ref: siv.number, notes: 'To ' + dept + (f.workOrder ? ' · job ' + f.workOrder : '') + ' · received by ' + f.receivedBy }, { silent: true }); return Object.assign({}, ln, { batches: mv.batches || [] }); });
            store.upsert('stockIssues', { id: siv.id, lines: lns });
          });
        } catch (e) { if (siv) { store.filter('stockMoves', mv => mv.issueId === siv.id).forEach(mv => store.remove('stockMoves', mv.id)); store.remove('stockIssues', siv.id); domain.rebuildBalances(); } ui.toast(e.message, 'error'); return false; }
        Proc.audit('Maintenance Issue', siv.number + ' — ' + dept + (f.workOrder ? ' (job ' + f.workOrder + ')' : '') + ': ' + want.map(w => w.q + ' ' + (w.it.unit || '') + ' ' + w.it.name).join(', '), siv.id);
        ui.toast(siv.number + ' — issued to ' + dept);
        if (print && C.printSIV) C.printSIV(siv.id);
        setTimeout(() => router.refresh(), 0); return true;
      } }]
    });
  }

  /* ================================================================ STOCK COUNT */
  function stockCount() {
    const list = items(); if (!list.length) return ui.toast('No items to count yet.', 'info');
    ui.modal({
      title: 'Stock count — maintenance store', size: 'lg', sticky: true,
      body: '<p class="muted small mb-2">Enter what is actually on the shelf. Leave a box blank to keep the balance as it is. Each difference is posted as a count correction in the running record. For a paper count, print the count sheet under Reports.</p>' +
        '<div class="form-grid mb-2"><div class="field s4"><label>Count date</label><input type="date" name="date" value="' + util.today() + '"></div><div class="field s8"><label>Counted by</label><input name="by" value="' + esc(domain.officer().name) + '"></div></div>' +
        '<div class="table-wrap" style="max-height:55vh;overflow:auto"><table class="table compact mn-lines"><thead><tr><th>Item</th><th class="num">Balance</th><th class="num" style="width:130px">Counted</th></tr></thead><tbody>' +
        list.map(i => '<tr><td><div class="t-title">' + esc(i.name) + '</div><div class="t-sub">' + esc([i.code, groupOf(i), i.location].filter(Boolean).join(' · ')) + '</div></td><td class="num mn-q">' + qtyFmt(i.onHand) + ' ' + esc(i.unit || '') + '</td><td class="num"><input class="input num" style="width:110px" type="number" min="0" step="any" data-c="' + i.id + '"></td></tr>').join('') + '</tbody></table></div>',
      actions: [{ label: 'Cancel', kind: 'ghost' }, { label: 'Post the count', kind: 'primary', icon: 'check', onClick: (close, m) => {
        const date = m.querySelector('[name=date]').value || util.today(), by = m.querySelector('[name=by]').value;
        let n = 0; const errs = [];
        store.batch(() => m.querySelectorAll('[data-c]').forEach(inp => {
          if (inp.value === '') return; const it = store.get('stockItems', inp.dataset.c); const diff = q2(util.num(inp.value) - util.num(it.onHand)); if (!diff) return;
          try { domain.postStock({ itemId: it.id, type: 'Adjustment', qty: diff, date, reason: 'Count correction', ref: 'Stock count', notes: 'Stock count' + (by ? ' by ' + by : '') + ': ' + qtyFmt(it.onHand) + ' → ' + qtyFmt(inp.value) }, { silent: true }); n++; }
          catch (e) { errs.push(it.name + ': ' + e.message); }
        }));
        if (errs.length) ui.toast(errs.join(' · '), 'error');
        Proc.audit('Maintenance Store', 'Stock count ' + date + ' — ' + n + ' ' + util.plural(n, 'correction'));
        ui.toast(n ? n + ' ' + util.plural(n, 'balance') + ' corrected' : 'Every count matched the balance'); setTimeout(() => router.refresh(), 0); return true;
      } }]
    });
  }

  /* ================================================================ REPORTS (letterhead PDFs) */
  const inP = (d, p) => !!d && d >= p.from && d <= p.to;
  const fGroup = { key: 'group', label: 'Group', options: () => GROUPS.filter(g => store.list('stockItems').some(i => i.maintenance && groupOf(i) === g)).map(g => [g, g]) };
  const fArea = { key: 'area', label: 'Issued to', options: () => Array.from(new Set(vouchers().map(s => s.department).filter(Boolean))).sort().map(d => [d, d]) };
  const fItem = { key: 'item', label: 'Item', options: () => items().map(i => [i.id, i.code + ' · ' + i.name]), quiet: true };
  const inGroup = (i, p) => !p.filters.group || groupOf(i) === p.filters.group;
  const allItems = p => store.list('stockItems').filter(i => i.maintenance && inGroup(i, p)).sort((a, b) => a.name.localeCompare(b.name));
  const issueMoves = p => { const ids = new Set(allItems(p).map(i => i.id)); return moves().filter(m => m.type === 'Issue' && ids.has(m.itemId) && inP(m.date, p) && (!p.filters.area || m.department === p.filters.area)); };
  const REPORTS = [
    { id: 'mnt-stock', own: 'maintenance', group: 'Maintenance Store', title: 'Maintenance Stock on Hand', icon: 'box', asAt: true, filters: [fGroup],
      desc: 'Every item in the maintenance store with the quantity and value on hand at a date.',
      build(p) {
        const all = moves();
        const rows = allItems(p).map(i => { const q = balanceAt(i.id, p.asAt, all); return { i, q, v: util.round2(q * util.num(i.avgCost)) }; }).filter(r => r.q !== 0 || r.i.status !== 'Inactive');
        const byG = {}; rows.forEach(r => { byG[groupOf(r.i)] = (byG[groupOf(r.i)] || 0) + r.v; });
        return { subtitle: 'As at ' + util.dateLong(p.asAt),
          kpis: [{ label: 'Items', value: util.int(rows.length) }, { label: 'Value on hand', value: util.money(util.sum(rows, r => r.v)) }, { label: 'Out of stock', value: util.int(rows.filter(r => r.q <= 0).length) }],
          chart: { title: 'Value by group', money: true, rows: Object.keys(byG).map(k => ({ label: k, value: byG[k] })).sort((a, b) => b.value - a.value) },
          sections: [{ title: 'Items', columns: [{ label: 'Code' }, { label: 'Item' }, { label: 'Group' }, { label: 'Bin' }, { label: 'Unit' }, { label: 'On hand', type: 'num' }, { label: 'Unit cost', type: 'money' }, { label: 'Value', type: 'money' }],
            rows: rows.map(r => [r.i.code, r.i.name, groupOf(r.i), r.i.location || '', r.i.unit || '', r.q, util.round2(r.i.avgCost), r.v]),
            totals: rows.length ? [['Total', '', '', '', '', '', '', util.round2(util.sum(rows, r => r.v))]] : null, empty: 'No items in the maintenance store.' }],
          notes: ['Values use each item’s current average cost.'] };
      } },
    { id: 'mnt-issues', own: 'maintenance', group: 'Maintenance Store', title: 'Maintenance Issues', icon: 'arrow-up-right', period: true, filters: [fGroup, fArea],
      desc: 'Every item issued in the period: voucher, date, where it went, the job and who received it.',
      build(p) {
        const ms = issueMoves(p).sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.ref || '').localeCompare(b.ref || ''));
        const iss = id => store.get('stockIssues', id) || {};
        const byA = {}; ms.forEach(m => { const k = m.department || 'Unspecified'; byA[k] = (byA[k] || 0) - util.num(m.value); });
        const vs = new Set(ms.map(m => m.issueId).filter(Boolean));
        return { kpis: [{ label: 'Vouchers', value: util.int(vs.size) }, { label: 'Lines issued', value: util.int(ms.filter(m => m.qty < 0).length) }, { label: 'Value issued', value: util.money(-util.sum(ms, m => util.num(m.value))) }],
          chart: { title: 'Value issued by area', money: true, rows: Object.keys(byA).map(k => ({ label: k, value: util.round2(byA[k]) })).sort((a, b) => b.value - a.value).slice(0, 12) },
          sections: [{ title: 'Items issued', optional: true, columns: [{ label: 'Date', type: 'date' }, { label: 'Voucher' }, { label: 'Issued to' }, { label: 'Job / WO' }, { label: 'Received by' }, { label: 'Item' }, { label: 'Qty', type: 'num' }, { label: 'Unit' }, { label: 'Value', type: 'money' }],
            rows: ms.map(m => { const s = iss(m.issueId); return [m.date, m.ref || '', m.department || '', s.workOrder || '', s.receivedBy || '', m.itemName + (m.qty > 0 ? ' (returned)' : ''), -q2(m.qty), m.unit || '', -util.round2(m.value)]; }),
            totals: ms.length ? [['Total', '', '', '', '', '', '', '', -util.round2(util.sum(ms, m => util.num(m.value)))]] : null, empty: 'Nothing was issued in this period.' }],
          notes: ['Corrections to a voucher are shown on their own line; returned quantities are negative.'] };
      } },
    { id: 'mnt-usage', own: 'maintenance', group: 'Maintenance Store', title: 'Usage by Item and Area', icon: 'chart', period: true, filters: [fGroup, fArea],
      desc: 'How much of each item was used in the period, and what each department or area took.',
      build(p) {
        const ms = issueMoves(p);
        const byI = {}; ms.forEach(m => { const r = byI[m.itemId] = byI[m.itemId] || { code: m.itemCode, name: m.itemName, unit: m.unit, q: 0, v: 0, n: new Set() }; r.q -= util.num(m.qty); r.v -= util.num(m.value); if (m.issueId) r.n.add(m.issueId); });
        const byA = {}; ms.forEach(m => { const k = m.department || 'Unspecified'; const r = byA[k] = byA[k] || { v: 0, n: new Set() }; r.v -= util.num(m.value); if (m.issueId) r.n.add(m.issueId); });
        const ir = Object.values(byI).filter(r => q2(r.q)).sort((a, b) => b.v - a.v), ar = Object.keys(byA).map(k => ({ k, v: byA[k].v, n: byA[k].n.size })).sort((a, b) => b.v - a.v);
        return { kpis: [{ label: 'Items used', value: util.int(ir.length) }, { label: 'Areas served', value: util.int(ar.length) }, { label: 'Value used', value: util.money(util.sum(ir, r => r.v)) }],
          chart: { title: 'Most used (value)', money: true, rows: ir.slice(0, 10).map(r => ({ label: r.name, value: util.round2(r.v) })) },
          sections: [{ title: 'By item', columns: [{ label: 'Code' }, { label: 'Item' }, { label: 'Unit' }, { label: 'Qty used', type: 'num' }, { label: 'Vouchers', type: 'num' }, { label: 'Value', type: 'money' }],
            rows: ir.map(r => [r.code, r.name, r.unit || '', q2(r.q), r.n.size, util.round2(r.v)]), totals: ir.length ? [['Total', '', '', '', '', util.round2(util.sum(ir, r => r.v))]] : null, empty: 'Nothing was used in this period.' },
          { title: 'By department / area', columns: [{ label: 'Issued to' }, { label: 'Vouchers', type: 'num' }, { label: 'Value', type: 'money' }],
            rows: ar.map(r => [r.k, r.n, util.round2(r.v)]), totals: ar.length ? [['Total', util.sum(ar, r => r.n), util.round2(util.sum(ar, r => r.v))]] : null, empty: 'Nothing was issued in this period.' }] };
      } },
    { id: 'mnt-movement', own: 'maintenance', group: 'Maintenance Store', title: 'Stock Movement Summary', icon: 'layers', period: true, filters: [fGroup],
      desc: 'For each item: opening balance, received, issued, adjusted and closing balance for the period.',
      build(p) {
        const all = moves(), dayBefore = util.addDays(p.from, -1);
        const rows = allItems(p).map(i => {
          const ms = all.filter(m => m.itemId === i.id && inP(m.date, p));
          const open = balanceAt(i.id, dayBefore, all), rec = util.sum(ms.filter(m => m.qty > 0 && (m.type === 'Receipt' || m.type === 'Opening')), m => m.qty);
          const iss = -util.sum(ms.filter(m => m.type === 'Issue'), m => m.qty), adj = util.sum(ms.filter(m => m.type !== 'Issue' && !(m.qty > 0 && (m.type === 'Receipt' || m.type === 'Opening'))), m => m.qty);
          return { i, open, rec: q2(rec), iss: q2(iss), adj: q2(adj), close: q2(open + rec - iss + adj) };
        }).filter(r => r.open || r.rec || r.iss || r.adj || r.close);
        return { kpis: [{ label: 'Items', value: util.int(rows.length) }, { label: 'Received (value)', value: util.money(util.sum(all.filter(m => inP(m.date, p) && m.qty > 0 && (m.type === 'Receipt' || m.type === 'Opening') && rows.some(r => r.i.id === m.itemId)), m => util.num(m.value))) },
          { label: 'Issued (value)', value: util.money(-util.sum(all.filter(m => inP(m.date, p) && m.type === 'Issue' && rows.some(r => r.i.id === m.itemId)), m => util.num(m.value))) }],
          sections: [{ title: 'Items', columns: [{ label: 'Code' }, { label: 'Item' }, { label: 'Unit' }, { label: 'Opening', type: 'num' }, { label: 'Received', type: 'num' }, { label: 'Issued', type: 'num' }, { label: 'Adjusted', type: 'num' }, { label: 'Closing', type: 'num' }],
            rows: rows.map(r => [r.i.code, r.i.name, r.i.unit || '', r.open, r.rec, r.iss, r.adj, r.close]), empty: 'No stock moved in this period.' }],
          notes: ['Adjusted covers stock counts, write-offs and other corrections.'] };
      } },
    { id: 'mnt-ledger', own: 'maintenance', group: 'Maintenance Store', title: 'Running Record (Bin Card)', icon: 'list', period: true, filters: [fGroup, fItem],
      desc: 'Every movement in the period in date order, with the balance after each one.',
      build(p) {
        const ids = new Set(allItems(p).filter(i => !p.filters.item || i.id === p.filters.item).map(i => i.id));
        const ms = moves().filter(m => ids.has(m.itemId) && inP(m.date, p)).sort((a, b) => (a.itemName || '').localeCompare(b.itemName || '') || (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''));
        const iss = id => store.get('stockIssues', id) || {};
        return { kpis: [{ label: 'Movements', value: util.int(ms.length) }, { label: 'Items', value: util.int(new Set(ms.map(m => m.itemId)).size) }],
          sections: [{ title: 'Movements', columns: [{ label: 'Item' }, { label: 'Date', type: 'date' }, { label: 'Type' }, { label: 'Reference' }, { label: 'To / from' }, { label: 'In', type: 'num' }, { label: 'Out', type: 'num' }, { label: 'Balance', type: 'num' }],
            rows: ms.map(m => { const s = iss(m.issueId); return [m.itemName, m.date, kindOf(m) + (m.correction ? ' (corr.)' : ''), (m.ref || '') + (s.workOrder ? ' · job ' + s.workOrder : ''), m.department || (m.supplierId ? domain.supplierName(m.supplierId) : '') || m.supplierName || m.reason || '', m.qty > 0 ? q2(m.qty) : '', m.qty < 0 ? q2(-m.qty) : '', q2(m.balanceAfter)]; }),
            empty: 'No movements in this period.' }] };
      } },
    { id: 'mnt-reorder', own: 'maintenance', group: 'Maintenance Store', title: 'Maintenance Items to Reorder', icon: 'alert', filters: [fGroup],
      desc: 'Items at or below their reorder level, with a suggested quantity to order.',
      build(p) {
        const rows = allItems(p).filter(i => i.status !== 'Inactive' && util.num(i.reorderLevel) > 0 && util.num(i.onHand) <= util.num(i.reorderLevel))
          .map(i => { const sug = util.num(i.reorderQty) || Math.max(0, util.num(i.reorderLevel) * 2 - util.num(i.onHand)); return { i, sug, cost: util.round2(sug * util.num(i.lastCost || i.avgCost)) }; });
        return { kpis: [{ label: 'To reorder', value: util.int(rows.length) }, { label: 'Estimated cost', value: util.money(util.sum(rows, r => r.cost)) }],
          sections: [{ title: 'Items', columns: [{ label: 'Code' }, { label: 'Item' }, { label: 'Unit' }, { label: 'In store', type: 'num' }, { label: 'Reorder at', type: 'num' }, { label: 'Suggested', type: 'num' }, { label: 'Est. cost', type: 'money' }],
            rows: rows.map(r => [r.i.code, r.i.name, r.i.unit || '', q2(r.i.onHand), util.num(r.i.reorderLevel), r.sug, r.cost]), totals: rows.length ? [['Total', '', '', '', '', '', util.round2(util.sum(rows, r => r.cost))]] : null, empty: 'No items are at or below their reorder level.' }] };
      } },
    { id: 'mnt-count', own: 'maintenance', group: 'Maintenance Store', title: 'Stock Count Sheet', icon: 'clipboard', filters: [fGroup],
      desc: 'A sheet for counting the maintenance store: balance on the system and a blank column for the count.',
      build(p) {
        const rows = allItems(p).filter(i => i.status !== 'Inactive').sort((a, b) => (a.location || '').localeCompare(b.location || '') || a.name.localeCompare(b.name));
        return { subtitle: 'Count date: ____________________',
          sections: [{ title: 'Items', columns: [{ label: 'Bin' }, { label: 'Code' }, { label: 'Item' }, { label: 'Unit' }, { label: 'System', type: 'num' }, { label: 'Counted' }, { label: 'Difference' }],
            rows: rows.map(i => [i.location || '', i.code, i.name, i.unit || '', q2(i.onHand), '', '']), empty: 'No items to count.' }] };
      } }
  ];
  if (Proc.reportPdf) Proc.reportPdf.register(REPORTS);

  /* ---------------------------------------------------------- registration */
  Proc.maintenance = { addItem, receive, issue, items };
  C.maintSummary = () => {
    const list = items(), mk = month(), ms = moves();
    return { items: list.length, value: util.sum(list, i => util.num(i.onHand) * util.num(i.avgCost)), low: list.filter(i => stateOf(i).cls).length,
      issued: Math.abs(util.sum(ms.filter(m => m.type === 'Issue' && util.monthKey(m.date) === mk), m => util.num(m.value))),
      vouchers: vouchers().filter(s => util.monthKey(s.issuedAt || s.date) === mk && (s.status === 'Issued' || s.status === 'Part issued')).length };
  };
  if (Proc.SECTIONS.indexOf('Maintenance') < 0) Proc.SECTIONS.splice(Proc.SECTIONS.indexOf('Records'), 0, 'Maintenance');
  Proc.page({ id: 'maintenance', title: 'Maintenance Store', icon: 'wrench', section: 'Maintenance', order: 10,
    count: () => { try { return items().filter(i => stateOf(i).cls).length; } catch (e) { return 0; } }, countAlert: true, render });
  Proc.quickCreate.push({ label: 'Maintenance — issue or receive', desc: 'The Maintenance Department store', icon: 'wrench', order: 28, onClick: () => router.go('maintenance') });
})();
