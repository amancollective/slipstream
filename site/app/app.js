/* Slipstream's dashboard: your apps, their channels, versions and rollbacks.
   On GitHub Pages (or with #demo) it runs a demo: the same server code, with
   300 pretend phones that check in, download, and roll back, all in this tab. */
(function () {
  'use strict';
  var E = window.SlipstreamEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('slipstream-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('slipstream-demo') === '1'; } catch (e) { return false; } })();
  var S = null, route = { view: 'apps' }, ui = { shown: null, busy: false };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6000); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function ago(iso) { if (!iso) return 'never'; var s = Math.round((Date.now() - Date.parse(iso)) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  var num = function (n) { return Number(n).toLocaleString(); };
  var appOf = function (id) { return S.apps.filter(function (a) { return a.id === id; })[0] || null; };

  /* ------------------------------------------------------------ the server, or the demo */
  async function api(method, path, body) {
    if (DEMO) return demo(method, path, body);
    var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Slipstream': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    var data = {};
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    if (data.apps) S = data;
    return data;
  }
  async function act(method, path, body, done) { try { var r = await api(method, path, body); if (done) toast(done); render(); return r; } catch (e) { toast(e.message); render(); return null; } }

  /* ------------------------------------------------------------ the demo: a server and 300 phones in this tab */
  var D = null;
  var enc = function (s) { return new TextEncoder().encode(s); };
  async function demoSetup() {
    var store = new E.store.Store({ now: function () { return Date.now(); } });
    var keys = await E.sign.newKeys();
    store.addApp({ name: 'Fernway', id: 'fernway', publicKey: keys.publicKey, tokenHash: 'x', tokenPrefix: 'sst_demo1234' });
    var bundles = new Map();
    var base = 'https://updates.example.com';
    // The phones talk to the demo server through this pretend network.
    var net = async function (url, init) {
      var u = new URL(url);
      var json = function (status, data) { return new Response(JSON.stringify(data), { status: status, headers: { 'Content-Type': 'application/json' } }); };
      try {
        if (u.pathname === '/v1/check') return json(200, E.api.check(store, JSON.parse(init.body), { baseUrl: base }));
        if (u.pathname === '/v1/report') return json(200, E.api.report(store, JSON.parse(init.body)));
        var m = u.pathname.match(/\/bundles\/(b_[a-z0-9]+)\/download$/);
        if (m && bundles.has(m[1])) return new Response(bundles.get(m[1]));
        return json(404, { error: 'Not found' });
      } catch (e) { return json(e.status || 400, { error: e.message }); }
    };
    var cfg = { server: base, app: 'fernway', channel: 'production', publicKey: keys.publicKey };
    var phones = [];
    for (var i = 0; i < 300; i++) {
      var p = new E.sim.SimDevice({ id: 'demo-phone-' + i + '-' + Math.random().toString(36).slice(2, 8), nativeVersion: i % 10 === 0 ? '1.3.0' : '1.4.0', platform: i % 3 ? 'ios' : 'android', config: cfg });
      p.updater = new E.core.Updater({ native: p.native, files: p.files, config: cfg, fetch: net });
      phones.push(p);
    }
    D = { store: store, keys: keys, bundles: bundles, phones: phones, broken: new Set(), cycles: 0 };
    await deploy('2.4.0', { channel: 'production', notes: 'Spring trail packs' }, true);
    await checkIn(true);
  }
  /** Builds and signs a pretend web bundle in the browser, like "slipstream deploy". */
  async function deploy(version, opts, quiet) {
    var files = [{ name: 'index.html', data: enc('<!doctype html><title>Fernway ' + version + '</title><script src="assets/app.js"></script>') }, { name: 'assets/app.js', data: enc('console.log("Fernway ' + version + '");' + (opts.broken ? 'throw new Error("checkout");' : '')) }, { name: 'assets/app.css', data: enc('body{font-family:system-ui}') }];
    var zip = E.zip.writeZip(files);
    var sig = await E.sign.signBundle(D.keys.privateKey, zip);
    var app = D.store.app('fernway');
    var r = await E.api.upload(D.store, app, zip, { version: version, signature: sig, channel: opts.channel, rollout: opts.rollout, minNative: opts.minNative, notes: opts.notes }, { keep: function (a, id, bytes) { D.bundles.set(id, bytes); } });
    if (opts.broken) D.broken.add(r.bundle.id);
    if (!quiet) toast('Signed and uploaded ' + version + (opts.channel ? ', live on ' + opts.channel + ' for ' + (opts.rollout || 100) + '% of phones.' : '.'));
  }
  /** Every phone opens the app: it starts, says it's ready (unless the version is broken), and checks for an update. */
  async function checkIn(quiet) {
    D.cycles++;
    var n = 0;
    for (var i = 0; i < D.phones.length; i++) {
      var p = D.phones[i];
      if (!quiet && Math.random() < 0.15) continue; // some phones don't open the app this time
      p.launch();
      var running = p.state.pending && p.serving === p.state.pending.name ? p.state.pending : p.state.current;
      if (running && D.broken.has(running.bundle)) p.rollBack(); else await p.updater.ready();
      try { var r = await p.updater.sync(); if (r.status === 'downloaded') n++; } catch (e) { /* offline, or refused */ }
    }
    if (!quiet) toast(n ? n + ' phone' + (n === 1 ? '' : 's') + ' downloaded an update, to load on their next launch.' : 'Phones checked in. Nothing new to download.');
  }
  function demoState() { return JSON.parse(JSON.stringify(E.api.dashboardState(D.store, { demo: true, passwordSet: true, baseUrl: 'https://updates.example.com' }))); }
  async function demo(method, path, body) {
    var r = path.split('?')[0];
    if (r === '/api/state') { S = demoState(); return S; }
    if (r === '/api/apps' && method === 'POST') throw new Error('The demo has one app. On your server, add as many as you like.');
    var res = await E.api.dashboard(D.store, method, r, body, { token: function () { return 'sst_demo' + Math.random().toString(36).slice(2, 14); }, hash: function (t) { return t; } });
    if (!res) throw new Error('Not found.');
    S = demoState();
    return Object.assign({}, S, res.data);
  }

  /* ------------------------------------------------------------ views */
  function appsView() {
    var main = [head('Apps', [el('a', { class: 'btn primary', href: '#/new', text: 'Add an app' })])];
    if (!S.apps.length) { main.push(el('div', { class: 'card stack' }, [el('h2', { text: 'Add your first app' }), el('p', { text: 'Each Capacitor app gets its own channels, versions and deploy token.' }), el('a', { class: 'btn primary', href: '#/new', text: 'Add an app' })])); return main; }
    main.push(el('div', { class: 'grid' }, S.apps.map(function (a) {
      return el('a', { class: 'card conn', href: '#/a/' + a.id }, [el('div', { class: 'row' }, [el('h2', { text: a.name, style: 'margin:0' }), el('span', { class: 'badge ' + (a.has_public_key ? 'ok' : 'wait'), text: a.has_public_key ? num(a.active.total) + ' active phones' : 'Needs a public key' })]),
        el('div', { class: 'meta' }, ['production ', el('code', { text: a.channels.production.version || 'built-in' }), a.channels.production.rollout < 100 ? ' to ' + a.channels.production.rollout + '%' : '', ' · beta ', el('code', { text: a.channels.beta.version || 'built-in' })])]);
    })));
    return main;
  }
  function newView() {
    var name = el('input', { required: true, maxlength: 80, placeholder: 'e.g. Fernway' });
    var key = el('textarea', { placeholder: 'Paste the public key from "slipstream keys". You can add it later.', style: 'min-height:90px' });
    return [head('Add an app'), el('form', { class: 'card stack', onsubmit: async function (e) { e.preventDefault(); var r = await act('POST', '/api/apps', { name: name.value, publicKey: key.value.trim() }); if (r) { ui.shown = { kind: 'token', id: r.id, value: r.token }; location.hash = '#/a/' + r.id; } } }, [field('Name', name), field('Public key', key, 'Slipstream only keeps bundles signed with the private key that goes with it.'), el('button', { class: 'btn primary', type: 'submit', text: 'Add it' })])];
  }
  function fleetCard(a) {
    var versions = Object.keys(a.active.by_version).filter(function (v) { return v !== 'builtin'; }).sort().reverse();
    var cls = {}; versions.forEach(function (v, i) { cls[v] = i === 0 ? 'v2' : i === 1 ? 'v1' : 'v3'; });
    var failed = new Set(a.bundles.filter(function (b) { return b.status === 'failed'; }).map(function (b) { return b.version; }));
    return el('div', { class: 'card' }, [
      el('h2', { text: 'The 300 pretend phones' }),
      el('p', { text: 'Each square is a phone. Press "Phones open the app" to have them start, say they\'re ready, and check for an update. A new version loads on their next launch, so it takes two rounds to spread.' }),
      el('div', { class: 'fleet', 'aria-hidden': 'true' }, D.phones.map(function (p) { var v = p.running; return el('span', { class: v === 'builtin' ? '' : failed.has(v) ? 'bad' : cls[v] || 'v3', title: v }); })),
      el('div', { class: 'legend' }, [el('span', {}, [el('i', { style: 'background:var(--sand)' }), 'built-in files'])].concat(versions.map(function (v) { return el('span', {}, [el('i', { class: '', style: 'background:' + (failed.has(v) ? 'var(--bad)' : cls[v] === 'v2' ? 'var(--acc)' : cls[v] === 'v1' ? '#1B6F84' : '#6E5BFF') }), v]); }))),
      el('div', { class: 'acts', style: 'margin-top:14px' }, [
        el('button', { class: 'btn primary', type: 'button', disabled: ui.busy, text: 'Phones open the app', onclick: function () { busy(function () { return checkIn(false); }); } }),
        el('button', { class: 'btn', type: 'button', disabled: ui.busy, text: 'Deploy a fix to 25%', onclick: function () { busy(function () { return deploy(nextVersion(a), { channel: 'production', rollout: 25, notes: 'Fixes the checkout button' }); }); } }),
        el('button', { class: 'btn danger', type: 'button', disabled: ui.busy, text: 'Deploy a broken version', onclick: function () { busy(function () { return deploy(nextVersion(a), { channel: 'production', rollout: 100, broken: true, notes: 'Crashes on start (on purpose)' }); }); } }),
      ]),
    ]);
  }
  function nextVersion(a) { var v = (a.bundles[0] && a.bundles[0].version) || '2.4.0'; var p = v.split('-')[0].split('.').map(Number); p[2] = (p[2] || 0) + 1; return p.join('.'); }
  async function busy(fn) { ui.busy = true; render(); try { await fn(); } catch (e) { toast(e.message); } ui.busy = false; await api('GET', '/api/state'); render(); }

  function appView(id) {
    var a = appOf(id);
    if (!a) return [head('Not found'), el('p', {}, [el('a', { href: '#/', text: 'See all apps' })])];
    var main = [head(a.name, [el('span', { class: 'badge ' + (a.has_public_key ? 'ok' : 'wait'), text: num(a.active.total) + ' active phones in 30 days' })])];
    if (ui.shown && ui.shown.id === a.id) main.push(el('div', { class: 'secret' }, [el('h2', { text: 'The deploy token' }), el('p', { text: 'The command line and CI use it to upload and release. Slipstream keeps only a fingerprint, so copy it now.' }), el('code', { text: ui.shown.value })]));
    if (S.setup.demo) main.push(fleetCard(a));
    var okVersions = a.bundles.filter(function (b) { return b.status !== 'failed'; });
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'Channels' })].concat(['production', 'staging', 'beta'].map(function (n) {
      var c = a.channels[n];
      var sel = el('select', { 'aria-label': 'Version for ' + n }, okVersions.map(function (b) { return el('option', { value: b.version, text: b.version, selected: b.version === c.version }); }));
      var pct = el('input', { type: 'number', min: 1, max: 100, value: c.rollout, 'aria-label': 'Rollout percent for ' + n });
      return el('div', { class: 'chan' }, [
        el('div', {}, [el('b', { text: n, style: 'color:var(--ink)' }), el('div', { class: 'meta', text: num(c.active) + ' phones' })]),
        el('div', {}, [el('span', { class: 'ver', text: c.version || 'built-in files' }), c.version && c.rollout < 100 ? el('span', { class: 'meta', text: ' to ' + c.rollout + '%' + (c.previous ? ', everyone else on ' + c.previous : ', everyone else on the built-in files') }) : null, c.version ? el('div', { class: 'bar' }, [el('i', { style: 'width:' + c.rollout + '%' })]) : null]),
        el('form', { onsubmit: function (e) { e.preventDefault(); act('POST', '/api/apps/' + a.id + '/channels/' + n, { version: sel.value, rollout: Number(pct.value) }, 'Released ' + sel.value + ' on ' + n + ' to ' + pct.value + '%.'); } }, okVersions.length ? [sel, pct, '%', el('button', { class: 'btn', type: 'submit', text: 'Release' }), c.version ? el('button', { class: 'btn danger', type: 'button', text: 'Roll back', onclick: function () { if (confirm('Roll ' + n + ' back to ' + (c.previous || 'the built-in files') + '? Phones switch on their next launch after they check in.')) act('POST', '/api/apps/' + a.id + '/channels/' + n, { rollback: true }, 'Rolled back.'); } }) : null] : [el('span', { class: 'meta', text: 'Deploy a version first.' })]),
      ]);
    }))));
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'Versions' }), a.bundles.length ? el('table', {}, [
      el('thead', {}, [el('tr', {}, ['Version', 'Health', 'Active', 'Applied', 'Rolled back', 'Size', ''].map(function (h) { return el('th', { text: h }); }))]),
      el('tbody', {}, a.bundles.map(function (b) {
        return el('tr', {}, [el('td', {}, [el('code', { text: b.version }), b.notes ? el('div', { class: 'meta', text: b.notes }) : null, b.channels.length ? el('div', { class: 'meta', text: 'on ' + b.channels.join(', ') }) : null]),
          el('td', {}, [el('span', { class: 'badge ' + (b.status === 'failed' ? 'bad' : 'ok'), text: b.status === 'failed' ? 'failed, not sent' : 'healthy' }), b.stats.rolled_back ? el('div', { class: 'meta', text: b.stats.failure_rate + '% rolled back' }) : null]),
          el('td', { text: num(b.stats.active) }), el('td', { text: num(b.stats.applied) }), el('td', { text: num(b.stats.rolled_back) }), el('td', { class: 'meta', text: (b.size / 1e6).toFixed(2) + ' MB' }),
          el('td', {}, [b.channels.length ? null : el('button', { class: 'btn danger', type: 'button', text: 'Remove', onclick: function () { if (confirm('Remove version ' + b.version + '?')) act('DELETE', '/api/apps/' + a.id + '/bundles/' + b.id, undefined, 'Removed.'); } })])]);
      })),
    ]) : el('p', { class: 'meta', text: 'Nothing deployed yet. Run "slipstream deploy" after your build.' })]));
    main.push(setupCard(a));
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'What happened' }), el('table', {}, [el('tbody', {}, a.log.map(function (l) { return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', { class: l.kind === 'error' ? 'error' : '', text: l.text })]); }))])]));
    return main;
  }
  function setupCard(a) {
    var key = el('textarea', { value: a.public_key || '', style: 'min-height:80px', 'aria-label': 'Public key' });
    var server = S.setup.baseUrl;
    return el('div', { class: 'card stack', style: 'max-width:none' }, [
      el('h2', { text: 'Set it up' }),
      el('p', {}, ['1. Make keys with ', el('code', { text: 'npx github:amancollective/slipstream keys' }), ' and paste the public key here.']),
      el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('PATCH', '/api/apps/' + a.id, { publicKey: key.value.trim() }, 'Saved the public key.'); } }, [key, el('button', { class: 'btn', type: 'submit', text: 'Save the public key' })]),
      el('p', { text: '2. Add the plugin and put this in capacitor.config.ts:' }),
      el('pre', { text: "plugins: {\n  Slipstream: {\n    server: '" + server + "',\n    app: '" + a.id + "',\n    channel: 'production',\n    publicKey: '" + (a.public_key ? a.public_key.slice(0, 24) + '…' : 'your public key') + "',\n  },\n},\n\n// In your app's start-up code:\nimport { Slipstream } from 'slipstream-capacitor';\nSlipstream.ready();\nSlipstream.sync();" }),
      el('p', {}, ['3. Deploy after each build, from your computer or CI. The deploy token starts with ', el('code', { text: a.token_prefix + '…' }), '.']),
      el('pre', { text: 'SLIPSTREAM_SERVER=' + server + ' SLIPSTREAM_APP=' + a.id + ' SLIPSTREAM_TOKEN=sst_… \\\n  npx github:amancollective/slipstream deploy --key slipstream-private.pem --channel production' }),
      el('div', { class: 'acts' }, [el('button', { class: 'btn', type: 'button', text: 'Make a new deploy token', onclick: async function () { if (!confirm('Make a new deploy token? The old one stops working, so update it in CI.')) return; var r = await act('POST', '/api/apps/' + a.id + '/token', {}); if (r) { ui.shown = { id: a.id, value: r.token }; render(); window.scrollTo(0, 0); } } }),
        S.setup.demo ? null : el('button', { class: 'btn danger', type: 'button', text: 'Remove this app', onclick: async function () { if (!confirm('Remove ' + a.name + ' and all its versions? Phones keep the version they have.')) return; if (await act('DELETE', '/api/apps/' + a.id)) location.hash = '#/'; } })]),
    ]);
  }

  /* ------------------------------------------------------------ routing */
  function parse() { var p = location.hash.replace(/^#\/?/, '').split('/'); if (p[0] === 'a' && p[1]) return { view: 'app', arg: p[1] }; if (p[0] === 'new') return { view: 'new' }; return { view: 'apps' }; }
  function render() {
    if (!S) return;
    var views = { apps: appsView, new: newView, app: function () { return appView(route.arg); } };
    var main = $('main'), y = window.scrollY;
    main.replaceChildren.apply(main, views[route.view]());
    window.scrollTo(0, y);
    document.querySelectorAll('[data-nav]').forEach(function (a) { var n = a.getAttribute('data-nav'); a.classList.toggle('on', n === route.view || (n === 'apps' && route.view === 'app')); });
  }
  window.addEventListener('hashchange', function () { var b = route; route = parse(); if (b.view !== route.view || b.arg !== route.arg) { if (!(ui.shown && ui.shown.id === route.arg)) ui.shown = null; window.scrollTo(0, 0); } render(); });
  function showLogin(passwordSet) { $('shell').hidden = true; $('login').hidden = false; if (!passwordSet) $('login-error').textContent = 'Set SLIPSTREAM_PASSWORD on the server to use the dashboard from another device.'; }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Slipstream': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var d = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = d.error || 'That didn\'t work.'; return; }
    start();
  });
  async function start() {
    try {
      if (DEMO) { $('demo-bar').hidden = false; if (!D) await demoSetup(); if (location.hash === '#/' || !location.hash) history.replaceState(null, '', location.pathname + '#/a/fernway'); }
      await api('GET', '/api/state');
      $('login').hidden = true; $('shell').hidden = false;
      route = parse(); render();
    } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
