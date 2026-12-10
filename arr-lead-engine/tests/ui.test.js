// Run: NODE_PATH=$(npm root -g) node tests/ui.test.js
const { chromium } = require('playwright');
const path = require('path');
const assert = require('assert');
const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' }).catch(() => chromium.launch());
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; window.confirm = () => true; });
  await page.goto(URL);

  // empty state
  ok(await page.locator('h1').innerText() === 'Welcome', 'empty state shows onboarding');

  // pure functions
  const pure = await page.evaluate(() => ({
    p1: normPhone('98765 43210'), p2: normPhone('+91 86678-49698'), p3: normPhone('04172 123456'), p4: normPhone('0091 98765 43210'),
    m1: isMobile('+919876543210'), m2: isMobile('+914172123456'), m3: isMobile('+971501234567'),
    csv: parseTable('Name,Company,Phone,Interest\nAli,"Ali, Leather ""Co""",9876543210,Website\n'),
    noh: parseTable('Foo Shoes\t9876543210\tshoe factory\tAmbur'),
  }));
  ok(pure.p1 === '+919876543210' && pure.p2 === '+918667849698' && pure.p3 === '+914172123456' && pure.p4 === '+919876543210', 'phone normalisation');
  ok(pure.m1 && !pure.m2 && pure.m3, 'mobile vs landline');
  ok(pure.csv.length === 1 && pure.csv[0].name === 'Ali, Leather "Co"' && pure.csv[0].contact === 'Ali' && pure.csv[0].notes === 'Website', 'CSV quoting + Code.gs sheet mapping');
  ok(pure.noh[0].name === 'Foo Shoes' && pure.noh[0].area === 'Ambur', 'headerless paste');

  // import with duplicates, landline, inbound
  await page.evaluate(() => go('discover'));
  await page.fill('#im_text', 'name,phone,industry,area,website,rating,reviews\nMaryam Leather Products,8667849698,Leather goods manufacturer,Melvisharam,,4.9,19\nMaryam Leather Products,+91 86678 49698,dup,Melvisharam,,,\nDyecode Craft,9003850628,Shoe factory,Melvisharam,,4.9,92\nHotel Landline,04172 222333,Restaurant,Ambur,http://example.com,4.1,30\nNo Phone Shop,,Shop,Ambur,,,');
  await page.click('text=Preview import');
  ok((await page.locator('.mbox').innerText()).includes('Duplicates skipped'), 'import preview');
  await page.click('button:has-text("Import 4")');
  const leads = await page.evaluate(() => L().map(l => ({ n: l.name, s: score(l), st: l.status })));
  ok(leads.length === 4, 'imported 4 unique leads, got ' + leads.length);
  ok(leads.find(l => l.n === 'Dyecode Craft').s > leads.find(l => l.n === 'Hotel Landline').s, 'no-website mobile lead outranks landline restaurant with site');

  // Places form: real selects with options, "Other" reveals text box, search sends chosen values
  await page.evaluate(() => go('discover'));
  ok(await page.locator('#pl_type_s option').count() > 10 && await page.locator('#pl_area_s option').count() >= 6, 'type/area dropdowns populated');
  ok(await page.locator('#pl_area_s').inputValue() === 'Melvisharam', 'area defaults to first configured area');
  await page.selectOption('#pl_type_s', '__other'); ok(await page.locator('#pl_type').isVisible(), '"Other" shows a text box');
  await page.fill('#pl_type', 'tannery');
  const sent = await page.evaluate(async () => { let body; S.backend = 'http://x'; const f = window.fetch; window.fetch = async (u, o) => { body = JSON.parse(o.body); return new Response(JSON.stringify({ leads: [] }), { status: 200 }); }; await A.search(); window.fetch = f; S.backend = ''; return body; });
  ok(sent.type === 'tannery' && sent.area === 'Melvisharam', 'search uses dropdown/other values');

  // Direct Places mode (no backend): paginates, drops closed + duplicate places, sends key + field mask
  const direct = await page.evaluate(async () => {
    S.placesKey = 'KEY'; S.backend = ''; const calls = []; const f = window.fetch;
    const pages = [{ places: [{ id: 'a', displayName: { text: 'A' }, internationalPhoneNumber: '+91 98765 43210' }, { id: 'b', displayName: { text: 'B' }, businessStatus: 'CLOSED_PERMANENTLY' }], nextPageToken: 't' }, { places: [{ id: 'a', displayName: { text: 'A' } }, { id: 'c', displayName: { text: 'C' } }] }];
    window.fetch = async (u, o) => { calls.push({ u, h: o.headers, b: JSON.parse(o.body) }); return new Response(JSON.stringify(pages.shift()), { status: 200 }); };
    const out = await discoverPlaces('shoe factory', 'Ambur', 60); window.fetch = f; S.placesKey = '';
    let err = ''; try { await discoverPlaces('x', 'y', 20); } catch (e) { err = e.message; }
    return { ids: out.map(p => p.placeId), key: calls[0].h['X-Goog-Api-Key'], q: calls[0].b.textQuery, tok: calls[1].b.pageToken, err };
  });
  ok(direct.ids.join() === 'a,c' && direct.key === 'KEY' && direct.q === 'shoe factory in Ambur' && direct.tok === 't', 'direct Places mode paginates and filters');
  ok(/API key/.test(direct.err), 'no key + no backend gives an actionable error');

  // OpenStreetMap search: geocode -> Overpass; parse tags, coverage note, mirror fallback, errors
  const osm = await page.evaluate(async () => {
    const f = window.fetch, calls = [];
    const els = [
      { type: 'node', id: 1, tags: { name: 'Zed Leathers', craft: 'shoemaker', phone: '+91 98765 43210; 04172 111', 'addr:street': 'Main Rd' } },
      { type: 'way', id: 2, tags: { name: 'No Phone Traders', shop: 'shoes', website: 'example.com' } },
      { type: 'node', id: 3, tags: { shop: 'shoes' } },
      { type: 'node', id: 1, tags: { name: 'Zed Leathers' } }];
    window.fetch = async (u) => {
      calls.push(u);
      if (u.includes('nominatim')) return new Response(JSON.stringify([{ lat: '12.93', lon: '79.23' }]), { status: 200 });
      if (u.includes('overpass-api.de')) return new Response('busy', { status: 504 });
      return new Response(JSON.stringify({ elements: els }), { status: 200 });
    };
    const { places: out, meta } = await osmSearch('Leather, shoes & footwear', 'Melvisharam', 10); window._meta = meta;
    window.fetch = async (u) => u.includes('nominatim') ? new Response('[]', { status: 200 }) : new Response('x', { status: 500 });
    let e1 = ''; try { await osmSearch('All shops', 'Nowhereville', 5); } catch (e) { e1 = e.message; }
    window.fetch = f;
    go('discover'); A.showFound(out, 'Melvisharam', 'note');
    return { meta: window._meta, out, calls: calls.length, e1, html: $('#pl_res').innerText, checked: [...document.querySelectorAll('.pf')].filter(c => c.checked).length, total: document.querySelectorAll('.pf').length };
  });
  ok(osm.out.length === 2 && osm.out[0].phone === '+91 98765 43210' && osm.out[0].placeId === 'osm:node/1' && osm.out[1].website === 'example.com', 'OSM parsing: skips unnamed + duplicate, takes first phone');
  ok(osm.meta.raw === 4 && osm.meta.named === 2 && osm.meta.lat === '12.930', 'OSM search reports matched/named counts and resolved location');
  ok(osm.calls === 3, 'OSM falls back to the mirror when the first Overpass server is busy');
  ok(/Could not locate/.test(osm.e1), 'unknown area gives a clear error');
  ok(/1 with a phone number/.test(osm.html) && osm.checked === 1 && osm.total === 2, 'coverage note shown; only phone-bearing rows pre-ticked');
  await page.evaluate(() => A.addFound());
  ok(await page.evaluate(() => L().some(l => l.name === 'Zed Leathers' && l.source === 'OpenStreetMap' && l.phone === '+919876543210')), 'added OSM lead keeps source and normalised phone');

  // Real button click path (mobile), empty OSM result must still be visible + explained; quick add
  await page.route('**/nominatim.openstreetmap.org/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify([{ lat: '12.93', lon: '79.23', display_name: 'Melvisharam, Ranipet, Tamil Nadu, India' }]) }));
  await page.route('**/overpass**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ elements: [] }) }));
  await page.evaluate(() => go('discover'));
  await page.click('details summary'); await page.click('button[onclick="A.osmSearch()"]'); await page.waitForSelector('#pl_res .tip');
  const empty = await page.locator('#pl_res').innerText();
  ok(/No new businesses/.test(empty) && /very little mapped/.test(empty) && /Melvisharam, Ranipet/.test(empty), 'empty OSM result is explained with the resolved place');
  await page.fill('#qa_name', 'Quick Leathers'); await page.fill('#qa_phone', '9000000001'); await page.press('#qa_phone', 'Enter');
  ok(await page.evaluate(() => L().some(l => l.name === 'Quick Leathers' && l.source === 'Manual (Maps)')) && await page.inputValue('#qa_name') === '', 'quick add saves on Enter and clears for the next');
  await page.fill('#qa_name', 'Quick Leathers'); await page.fill('#qa_phone', '90000 00001'); await page.press('#qa_phone', 'Enter');
  ok(await page.evaluate(() => L().filter(l => l.name === 'Quick Leathers').length) === 1, 'quick add rejects duplicates');

  // Google key UX: mapped error messages, Test key button, OSM collapsed but present, Quick add kept
  const gk = await page.evaluate(async () => {
    const f = window.fetch, res = {};
    const err = (status, message, st) => { window.fetch = async () => new Response(JSON.stringify({ error: { message, status: st } }), { status }); return placesDirect('x', 5).then(() => 'no error', e => e.message); };
    S.placesKey = 'K';
    res.ref = await err(403, 'Requests from referer <empty> are blocked.', 'PERMISSION_DENIED');
    res.dis = await err(403, 'Places API (New) has not been used in project 1 before or it is disabled.', 'PERMISSION_DENIED');
    res.bill = await err(403, 'This API method requires billing to be enabled.', 'PERMISSION_DENIED');
    res.bad = await err(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT');
    window.fetch = async () => new Response(JSON.stringify({ places: [{ id: 'z', displayName: { text: 'Z' } }] }), { status: 200 });
    go('settings'); document.querySelector('#s_pk').value = 'K2'; await A.testKey(); res.toast = $('#toast').textContent;
    window.fetch = f; S.placesKey = ''; go('discover');
    res.details = !!document.querySelector('details summary') && !!document.querySelector('#qa_name') && !!document.querySelector('#pl_type_s');
    res.order = [...document.querySelectorAll('.card h2, details summary')].map(e => e.innerText.slice(0, 12));
    return res;
  });
  ok(/allowed websites|isn't on the list/.test(gk.ref) && /Places API \(New\)/.test(gk.dis) && /billing/i.test(gk.bill) && /not valid/.test(gk.bad), 'Google errors mapped to plain-English fixes');
  ok(/Key works/.test(gk.toast), 'Test key button reports success');
  ok(gk.details, 'Quick add + Google search present, OSM inside collapsed details');

  // Website triage + opportunity + PageSpeed audit
  const site = await page.evaluate(async () => {
    const mk = (o) => newLead({ name: 'T', phone: '9000011111', ...o }), out = {};
    out.kinds = ['', 'https://www.acme.in/', 'http://acme.in', 'https://facebook.com/acme', 'https://instagram.com/acme', 'https://acme.wixsite.com/x', 'https://sites.google.com/view/x', 'javascript:alert(1)', 'https://acme.business.site'].map(w => { const si = siteInfo(mk({ website: w })); return si.kind + (si.http ? '+http' : ''); });
    const none = opportunity(mk({ reviews: 92, rating: 4.9 })), soc = opportunity(mk({ website: 'https://facebook.com/acme' })), bld = opportunity(mk({ website: 'https://a.wixsite.com/x' }));
    out.none = [none.headline, none.items[0].issue, none.pkg.name]; out.soc = [soc.headline, soc.items[0].issue]; out.bld = bld.headline;
    // PSI
    const psi = (perf, seo, viewport, https) => ({ lighthouseResult: { finalDisplayedUrl: 'https://acme.in/', categories: { performance: { score: perf }, seo: { score: seo }, 'best-practices': { score: .9 }, accessibility: { score: .8 } },
      audits: { 'is-on-https': { score: https ? 1 : 0 }, viewport: { score: viewport ? 1 : 0 }, 'meta-description': { score: 1 }, 'largest-contentful-paint': { numericValue: 6400 }, 'final-screenshot': { details: { data: 'data:image/jpeg;base64,AAAA' } } } } });
    const f = window.fetch; let calls = [];
    S.placesKey = 'K';
    window.fetch = async (u) => { calls.push(u); return new Response(JSON.stringify(psi(.32, .6, false, true)), { status: 200 }); };
    const l = mk({ website: 'https://acme.in', reviews: 30, rating: 4.5 }); addLeads([l]);
    const before = score(l); await auditLead(l); const op = opportunity(l);
    out.psi = { ok: l.audit.ok, perf: l.audit.perf, viewport: l.audit.hasViewport, wa: l.audit.hasWhatsapp, url: calls[0].includes('key=K') && calls[0].includes('strategy=mobile') && calls[0].includes('category=seo'),
      issues: op.items.map(i => i.issue), scoreUp: score(l) > before, shot: shotGet(l.id).startsWith('data:image/'), pkg: op.pkg && op.pkg.name };
    // unreachable site
    window.fetch = async () => new Response(JSON.stringify({ error: { message: 'Lighthouse returned error: FAILED_DOCUMENT_REQUEST. Lighthouse was unable to reliably load the page you requested.' } }), { status: 500 });
    const d = mk({ website: 'https://dead.example' }); addLeads([d]); await auditLead(d);
    out.dead = [d.audit.unreachable, opportunity(d).items[0].issue];
    // errors are actionable
    window.fetch = async () => new Response(JSON.stringify({ error: { message: 'PageSpeed Insights API has not been used in project 1 before or it is disabled.' } }), { status: 403 });
    let e1 = ''; try { await auditLead(mk({ website: 'https://z.example' })); } catch (e) { e1 = e.message; }
    out.err = e1;
    // social/none can't be audited
    let e2 = ''; try { await auditLead(mk({ website: 'https://facebook.com/x' })); } catch (e) { e2 = e.message; }
    out.social = e2;
    window.fetch = f; S.placesKey = '';
    // results cards show the real link, chip and opportunity; hostile URL is not linked
    go('discover');
    A.showFound([{ placeId: 'g1', name: 'Has Site', phone: '+919000022222', website: 'http://hassite.in/?utm=1', industry: 'shoe', rating: 4.8, reviews: 40 }, { placeId: 'g2', name: 'FB Only', phone: '+919000033333', website: 'https://facebook.com/fbonly', industry: 'shoe' }, { placeId: 'g3', name: 'Nothing', phone: '+919000044444', website: '', industry: 'shoe' }, { placeId: 'g4', name: 'Evil', phone: '+919000055555', website: 'javascript:alert(1)', industry: 'shoe' }], 'Melvisharam', '');
    out.html = document.querySelector('#pl_res').innerText;
    out.links = [...document.querySelectorAll('#pl_res a')].map(a => [a.href, a.rel, a.target]);
    out.bad = document.querySelectorAll('#pl_res a[href^="javascript"]').length;
    // lead modal + leads table
    A.open(l.id); out.modal = document.querySelector('#mbox').innerText; out.img = !!document.querySelector('#mbox img'); closeModal();
    go('leads'); out.table = document.querySelector('#leadres').innerText;
    return out;
  });
  ok(site.kinds.join() === 'none,real,real+http,social,social,builder,builder,none,social', 'website triage classifies real / http / social / builder / invalid: ' + site.kinds.join());
  ok(site.none[0] === 'No website' && site.none[2] === 'Business' && /Facebook page only/.test(site.soc[0]) && site.bld === 'Free-builder site', 'opportunity headlines + package suggestion');
  ok(site.psi.ok && site.psi.perf === 32 && site.psi.viewport === false && site.psi.wa === undefined && site.psi.url, 'PageSpeed result parsed (scores, mobile flag, unknown WhatsApp left unknown)');
  ok(site.psi.issues.some(i => /Not mobile-friendly/.test(i)) && site.psi.issues.some(i => /Slow on mobile \(32\/100, main content appears after 6.4s/.test(i)) && !site.psi.issues.some(i => /WhatsApp/.test(i)), 'issues listed from audit; no false WhatsApp claim');
  ok(site.psi.scoreUp && site.psi.shot && site.psi.pkg === 'Business', 'audit raises fit score, stores screenshot, suggests Business package');
  ok(site.dead[0] === true && /did not load/.test(site.dead[1]), 'unreachable site becomes a top opportunity');
  ok(/PageSpeed Insights API/.test(site.err) && /nothing to audit/.test(site.social), 'audit errors are actionable; social pages not audited');
  ok(/hassite\.in/.test(site.html) && /Facebook page only/.test(site.html) && /No website/.test(site.html) && /http, not secure/.test(site.html) && /💡/.test(site.html), 'results show real website, chips and opportunity');
  ok(site.links.every(x => x[1].includes('noopener') && x[2] === '_blank') && site.links.length === 2 && site.bad === 0, 'website links open safely; javascript: URL not linked');
  ok(/What is missing/.test(site.modal) && /Not mobile-friendly/.test(site.modal) && /Suggested package: Business/.test(site.modal) && site.img && /Mobile speed 32/.test(site.modal), 'lead screen shows findings, opportunity, package, screenshot');
  ok(/Website \/ opportunity/.test(site.table) && /No website/.test(site.table), 'leads table has opportunity column');

  // Landing page generator: HTML safety, GitHub branch/commit/merge flow, message drafting
  const lp = await page.evaluate(async () => {
    const out = {}, calls = [], f = window.fetch;
    const l = newLead({ name: 'Maryam <img src=x onerror=alert(1)> Leather', industry: 'Leather goods manufacturer', area: 'Melvisharam', phone: '8667849698', rating: 4.9, reviews: 19, mapsUrl: 'https://maps.google.com/?cid=1', email: 'a@b.in' });
    addLeads([l]);
    S.myPhone = '+919999900000'; S.ghToken = ''; 
    out.needsSetup = await lpCommit(l).then(() => 'no', e => e.message);
    S.ghToken = 'tok'; S.ghRepo = 'aminullah112-oss/digital-solutions'; S.ghBase = 'master';
    let files = {};
    window.fetch = async (u, o = {}) => {
      const m = o.method || 'GET', path = u.replace('https://api.github.com/repos/aminullah112-oss/digital-solutions', '');
      calls.push(m + ' ' + path);
      const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
      if (path.startsWith('/git/ref/heads/lp-')) return json({ message: 'Not Found' }, 404);
      if (path === '/git/ref/heads/master') return json({ object: { sha: 'BASESHA' } });
      if (path === '/git/refs' && m === 'POST') return json({}, 201);
      if (path.startsWith('/contents/') && m === 'GET') return files[path.split('?')[0]] ? json({ sha: 'FILESHA' }) : json({ message: 'Not Found' }, 404);
      if (path.startsWith('/contents/') && m === 'PUT') { const b = JSON.parse(o.body); files[path] = b; return json({ commit: { sha: 'COMMIT' + Object.keys(files).length + (b.sha || '') } }, 201); }
      if (path === '/merges') { calls.push('MERGE ' + o.body); return json({}, 201); }
      return json({ message: 'unexpected ' + path }, 500);
    };
    await lpCommit(l);
    out.calls = calls.slice(); out.lp = { ...l.lp };
    const put = Object.values(files)[0]; out.branch = put.branch; out.html = decodeURIComponent(escape(atob(put.content)));
    // regenerate updates the same file (sha supplied) and keeps slug
    const slug = l.lp.slug; await lpCommit(l); out.regen = [l.lp.slug === slug, calls[calls.length - 1], JSON.parse(Object.values(files)[0] ? JSON.stringify(Object.values(files)[0]) : '{}').sha];
    // publish
    await lpPublish(l); out.pub = [l.lp.status, calls[calls.length - 1]];
    // message + follow-up template switch
    out.msg = renderTpl('sitedemo', l); out.fu = nextTouch({ ...l, step: 1, status: 'Contacted', lp: { ...l.lp, sent: true } }).tpl + '/' + nextTouch({ ...l, step: 1, status: 'Contacted' }).tpl;
    l.status = 'Qualified'; l.step = 0; l.nextDate = today();
    openWA(l, 'sitedemo', out.msg); confirmPending(l.id, 1); out.sent = [l.lp.sent, l.status, l.step, l.activities.some(a => a.type === 'Message Sent' && a.tpl === 'sitedemo')];
    window.__opened = [];
    // token errors
    window.fetch = async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
    out.e401 = await gh('/git/ref/heads/x').then(() => '', e => e.message);
    window.fetch = async () => new Response(JSON.stringify({ message: 'Resource not accessible' }), { status: 403 });
    out.e403 = await gh('/git/ref/heads/x').then(() => '', e => e.message);
    window.fetch = f;
    // older saved settings get the new templates
    out.mig = mergeSettings({ templates: [{ id: 'intro', name: 'x', body: 'y' }] }).templates.map(t => t.id).filter(i => ['sitedemo', 'fu_demo'].includes(i)).join();
    // button visibility in the lead screen
    const nw = newLead({ name: 'No Site', phone: '9000012345' }), sw = newLead({ name: 'Has Site', phone: '9000012346', website: 'https://hassite.example' }), fb = newLead({ name: 'FB', phone: '9000012347', website: 'https://facebook.com/x' });
    out.btn = [lpBlock(nw).includes('Create landing page'), lpBlock(sw) === '', lpBlock(fb).includes('Create landing page'), lpBlock(l).includes('Draft proposal message')];
    out.brief = lpBrief(nw);
    out.backup = (() => { S.ghToken = 'secret'; const s = structuredClone(S); s.ghToken = ''; return JSON.stringify(s).includes('secret'); })();
    return out;
  });
  ok(lp.needsSetup === 'NEEDS_SETUP', 'landing page asks for setup when no GitHub token');
  ok(lp.calls[0].startsWith('GET /git/ref/heads/lp-') && lp.calls[1] === 'GET /git/ref/heads/master' && lp.calls[2] === 'POST /git/refs' && lp.calls[4].startsWith('PUT /contents/prospects/'), 'creates a new branch from base, then commits the page: ' + lp.calls.join(' | '));
  ok(lp.branch === lp.lp.branch && /^lp-maryam-img/.test(lp.branch) && !/[<>]/.test(lp.lp.slug), 'branch and slug are safe and unique');
  ok(!/<img src=x onerror/.test(lp.html) && /&lt;img src=x onerror=alert\(1\)&gt;/.test(lp.html), 'hostile business name is escaped in the page');
  ok(/noindex/.test(lp.html) && /Content-Security-Policy/.test(lp.html) && /Sample website prepared for/.test(lp.html), 'page is noindex, has CSP and a sample ribbon');
  ok(/tel:\+918667849698/.test(lp.html) && /wa\.me\/918667849698/.test(lp.html) && /4\.9 · 19 Google reviews/.test(lp.html) && /wa\.me\/919999900000/.test(lp.html), 'page uses the real phone, WhatsApp, Google rating and ARR contact');
  ok(!/testimonial|years of experience|since 19|since 20|ISO/i.test(lp.html), 'page invents no testimonials, years or certifications');
  ok(lp.regen[0] && lp.regen[2] === 'FILESHA', 'regenerate updates the same page (file sha supplied)');
  ok(lp.pub[0] === 'live' && /MERGE .*"base":"master".*"head":"lp-maryam/.test(lp.pub[1]), 'publish merges branch into base');
  ok(lp.lp.previewUrl.startsWith('https://rawcdn.githack.com/aminullah112-oss/digital-solutions/COMMIT') && lp.lp.liveUrl.startsWith('https://aminullah112-oss.github.io/digital-solutions/prospects/'), 'preview and live links are built');
  ok(/aminullah112-oss\.github\.io\/digital-solutions\/prospects\/maryam-img/.test(lp.msg) && /sample website for/.test(lp.msg) && /STOP/.test(lp.msg) && /Starter/.test(lp.msg), 'proposal draft contains the live site link, packages and opt-out');
  ok(lp.sent[0] === true && lp.sent[1] === 'Contacted' && lp.sent[2] === 1 && lp.sent[3], 'confirmed send marks demo sent and advances the cadence');
  ok(lp.fu === 'fu_demo/fu1', 'follow-up asks about the sample site once it has been sent');
  ok(/rejected the token/.test(lp.e401) && /Contents: Read and write/.test(lp.e403), 'GitHub token errors are actionable');
  ok(lp.mig === 'sitedemo,fu_demo', 'existing users get the new templates');
  ok(lp.btn.join() === 'true,true,true,true', 'Create landing page shows only for no-site and social-only leads');
  ok(/Use ONLY the facts below/.test(lp.brief) && /No Site/.test(lp.brief), 'Claude Code brief generated');

  // Render the generated page for real
  const html = await page.evaluate(() => buildLanding(newLead({ name: 'Dyecode Craft', industry: 'Shoe factory', area: 'Melvisharam', phone: '9003850628', rating: 4.9, reviews: 92, address: '12 Main Rd, Melvisharam', mapsUrl: 'https://maps.google.com/?cid=9' })));
  const lpPage = await (await browser.newContext({ viewport: { width: 390, height: 900 } })).newPage();
  const lpErr = []; lpPage.on('pageerror', e => lpErr.push(e.message));
  await lpPage.route('**/*', r => r.request().url().startsWith('http') ? r.abort() : r.continue());
  await lpPage.setContent(html);
  ok(await lpPage.locator('h1').innerText() === 'Dyecode Craft' && await lpPage.locator('.bar .btn').count() === 2 && lpErr.length === 0, 'generated page renders with sticky call/WhatsApp bar and no script errors');
  ok(!(await lpPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), 'generated page has no horizontal overflow on a phone');
  await lpPage.evaluate(() => window.open = (u) => { window.__wa = u; });
  await lpPage.fill('input[name=n]', 'Ravi'); await lpPage.fill('textarea', 'Need 200 pairs'); await lpPage.click('form button');
  ok(/wa\.me\/919003850628\?text=Hello%20Dyecode%20Craft%2C%20I%20am%20Ravi/.test(await lpPage.evaluate(() => window.__wa)), 'enquiry form opens WhatsApp to the business with the message');
  await lpPage.screenshot({ path: '/tmp/claude-0/patch/lp-m.png', fullPage: true });

  // Already-approached businesses are hidden; search keeps looking for new ones; wider search rings
  const nb = await page.evaluate(async () => {
    const out = {}, f = window.fetch, reqs = [];
    // CRM already holds: a contacted clinic (by phone), a lost one (by placeId), a deleted one, and a new-status one
    const mk = o => { const l = newLead(o); db.push(l); return l; };
    mk({ name: 'Old Clinic A', phone: '9111111111', area: 'Ambur', status: 'Contacted' });
    mk({ name: 'Lost Clinic B', phone: '', placeId: 'pB', area: 'Ambur', status: 'Lost' });
    const gone = mk({ name: 'Gone Clinic C', phone: '9333333333', area: 'Ambur' }); gone.deleted = true;
    mk({ name: 'Fresh Status D', phone: '9444444444', area: 'Ambur' });
    save();
    const pl = (id, name, phone, lat, lng) => ({ id, displayName: { text: name }, internationalPhoneNumber: phone, location: { latitude: lat, longitude: lng }, userRatingCount: 5, rating: 4.5 });
    const pages = { a: { places: [pl('pA', 'Old Clinic A (Google name differs)', '+91 91111 11111', 12.80, 79.20), pl('pB', 'Lost Clinic B', '', 12.80, 79.21), pl('pC', 'Gone Clinic C', '+91 93333 33333', 12.81, 79.2), pl('pD', 'Fresh Status D', '+91 94444 44444', 12.8, 79.2), pl('pN1', 'Brand New One', '+91 95555 55555', 12.82, 79.22)], nextPageToken: 't2' },
      b: { places: [pl('pN2', 'Brand New Two', '+91 96666 66666', 12.79, 79.19), pl('pN3', 'Brand New Three', '', 12.79, 79.18)] } };
    S.placesKey = 'K'; S.backend = '';
    window.fetch = async (u, o) => { const b = JSON.parse(o.body); reqs.push(b); return new Response(JSON.stringify(b.pageToken ? pages.b : (b.locationRestriction ? { places: [pl('R' + reqs.length + 'a', 'Ring Clinic ' + reqs.length, '+91 97000 0000' + reqs.length, 12.9, 79.3)] } : pages.a)), { status: 200 }); };
    go('discover'); document.querySelector('#pl_type_s').value = 'clinic'; document.querySelector('#pl_area_s').value = 'Ambur'; document.querySelector('#pl_max').value = '20';
    await A.search();
    out.txt = document.querySelector('#pl_res').innerText; out.names = [...document.querySelectorAll('#pl_res .rmain > b:first-child')].map(b => b.innerText);
    out.reqs0 = reqs.length; out.centre = M.centers['clinic|Ambur'];
    // toggle shows hidden ones greyed out and disabled
    A.toggleHidden(); out.shown = document.querySelectorAll('#pl_res .row').length; out.disabled = document.querySelectorAll('#pl_res input.pf:disabled').length; A.toggleHidden();
    // adding removes them from the list but keeps the rest on screen; a fresh search will not offer them again
    A.addFound(); out.afterAdd = [...document.querySelectorAll('#pl_res .rmain > b:first-child')].map(b => b.innerText);
    // wider search: 4 restricted rectangles, ring persisted, known ones filtered
    reqs.length = 0; await A.findMore();
    out.ringReq = reqs.map(r => !!r.locationRestriction && r.textQuery); out.ring = M.rings['clinic|Ambur']; out.ringTxt = document.querySelector('#pl_res').innerText;
    const rect = reqs[0].locationRestriction.rectangle; out.rect = [rect.low.longitude > out.centre.lng + 0.02, Math.abs((rect.high.latitude - rect.low.latitude) * 111 - 8) < 0.5];
    reqs.length = 0; await A.findMore(); out.ring2 = M.rings['clinic|Ambur'];
    // everything known -> clear message
    window.fetch = async () => new Response(JSON.stringify({ places: [pl('pA', 'Old Clinic A', '+91 91111 11111', 1, 1)] }), { status: 200 });
    await A.search(); out.none = document.querySelector('#pl_res').innerText;
    window.fetch = f; S.placesKey = '';
    return out;
  });
  ok(!nb.names.some(n => /Old Clinic|Lost Clinic|Gone Clinic|Fresh Status/.test(n)) && nb.names.length === 3, 'contacted, lost, deleted and already-logged businesses are hidden (matched by phone or place id): ' + nb.names.join(' | '));
  ok(/3 new businesses/.test(nb.txt) && /4 already in your CRM hidden/.test(nb.txt), 'note says how many were hidden');
  ok(nb.shown === 7 && nb.disabled === 4, 'Show them reveals the known ones greyed out and not selectable');
  ok(nb.afterAdd.join() === 'Brand New Three', 'after adding the ticked ones, results stay on screen and the added ones disappear: ' + nb.afterAdd.join(' | '));
  ok(nb.ringReq.length === 4 && nb.ringReq.every(x => x === 'clinic') && nb.ring === 1 && nb.ring2 === 2, 'wider search runs 4 location-restricted requests and remembers the ring');
  ok(nb.rect[0] && nb.rect[1], 'ring rectangles are offset from the centre and about 8 km wide');
  ok(/Ring Clinic/.test(nb.ringTxt) && /ring 1/.test(nb.ringTxt), 'wider results are shown as new businesses');
  ok(/No new businesses/.test(nb.none) && /Search wider/.test(nb.none) && /already in your CRM/.test(nb.none), 'when everything is known, says so and offers a wider search');

  // inbound import goes straight to reply queue
  await page.evaluate(() => go('discover'));
  await page.fill('#im_text', 'Name,Company,City,Phone,Email,Interest,Message\nRafi,Rafi Traders,Chennai,9444012345,r@x.com,Website,Need a site');
  await page.check('#im_in'); await page.click('text=Preview import'); await page.click('button:has-text("Import 1")');
  ok((await page.locator('.group h2').first().innerText()).includes('Reply to these first'), 'inbound enquiry lands in reply-first group');

  // today: WhatsApp flow — open must NOT count as sent
  const first = await page.evaluate(() => buildQueue().fresh[0].id);
  await page.evaluate(id => A.wa(id), first);
  let st = await page.evaluate(id => ({ o: window.__opened, sent: byId(id).activities.filter(a => a.type === 'Message Sent').length, pend: !!byId(id).pending, url: window.__opened[0] }), first);
  ok(st.o.length === 1 && st.sent === 0 && st.pend, 'opening WhatsApp does not log a send');
  ok(/^https:\/\/wa\.me\/91\d{10}\?text=/.test(st.url), 'wa.me url has digits only');
  ok(decodeURIComponent(st.url).includes('STOP'), 'intro carries opt-out line');
  ok(await page.locator('.banner').count() === 1, 'confirmation banner shown');
  await page.evaluate(id => A.confirm(id, 1), first);
  let l = await page.evaluate(id => { const x = byId(id); return { st: x.status, step: x.step, nd: x.nextDate, na: x.nextAction, peak: x.peak }; }, first);
  ok(l.st === 'Contacted' && l.step === 1 && l.nd === await page.evaluate(() => addDays(2)) && l.peak === 2, 'confirm -> Contacted, step 1, follow-up in 2 days');

  // cadence walk: fu1 (+2d) -> call (+3) -> proof -> breakup -> nurture
  const walk = await page.evaluate(id => {
    const x = byId(id), seq = [];
    for (let i = 0; i < 4; i++) { const nt = nextTouch(x); seq.push(nt.tpl); if (nt.ch === 'call') { A.callDone(id, 'noanswer'); A.callDone(id, 'noanswer'); } else { x.pending = { tpl: nt.tpl, text: 'x', at: nowIso(), cadence: true }; confirmPending(id, 1); } }
    return { seq, status: x.status, step: x.step, nd: x.nextDate, na: x.nextAction, exp: addDays(S.nurtureDays), cycles: x.cycles };
  }, first);
  ok(walk.seq.join() === 'fu1,call,proof,breakup' && walk.status === 'Nurture' && walk.nd === walk.exp && walk.cycles === 1, 'full cadence ends in Nurture: ' + JSON.stringify(walk));

  // a call attempt during a WhatsApp step must not advance cadence
  const dy = await page.evaluate(() => { const x = L().find(l => l.name === 'Dyecode Craft'); return x.id; });
  const callSafe = await page.evaluate(id => { const x = byId(id); if (x.status === 'Nurture') return null; const before = x.step; A.callDone(id, 'noanswer'); return [before, x.step]; }, dy);
  if (callSafe) ok(callSafe[0] === callSafe[1], 'stray call attempt does not skip a WhatsApp step');

  // reply stops cadence and creates reply task
  const r = await page.evaluate(() => {
    const x = L().find(l => l.name === 'Hotel Landline');
    x.pending = { tpl: 'intro', text: 'x', at: nowIso(), cadence: true }; confirmPending(x.id, 1);
    applyReply(x, 'price', { text: 'rate?' }); commit(x);
    const q = buildQueue();
    return { st: x.status, inReply: q.reply.some(l => l.id === x.id), tpl: templateStats().find(t => t.id === 'intro') };
  });
  ok(r.st === 'Replied' && r.inReply && r.tpl.replies >= 1, 'price reply -> Replied, in reply queue, attributed to template');

  // landline: no WhatsApp
  const ll = await page.evaluate(() => { const x = L().find(l => l.name === 'Hotel Landline'); return waOK(x); });
  ok(ll === false, 'landline is not WhatsApp-able');

  // proposal -> won
  const pw = await page.evaluate(() => {
    const x = L().find(l => l.name === 'Hotel Landline');
    x.pending = { kind: 'proposal', value: 30000, text: 'p', tpl: 'proposal', at: nowIso() }; confirmPending(x.id, 1);
    const afterP = { st: x.status, v: x.proposalValue, na: x.nextAction };
    closeWon(x, 28000, ''); commit(x);
    return { afterP, st: x.status, v: x.proposalValue, nd: x.nextDate, peak: x.peak, f: funnel().map(f => f[1]) };
  });
  ok(pw.afterP.st === 'Proposal' && pw.afterP.v === 30000, 'proposal sent -> Proposal stage');
  ok(pw.st === 'Won' && pw.v === 28000 && pw.peak === 6 && pw.f[5] === 1, 'won -> revenue + funnel peak');

  // render every page, open modal for each lead, no exceptions
  for (const p of ['today', 'pipeline', 'leads', 'discover', 'analytics', 'settings']) { await page.evaluate(p => go(p), p); await page.waitForTimeout(50); }
  await page.evaluate(() => { for (const l of L()) { A.open(l.id); } closeModal(); });

  // settings save round trip + bad regex rejected
  await page.evaluate(() => go('settings'));
  await page.fill('#s_me', 'Amin U'); await page.fill('#s_port', 'aminullah.example/portfolio'); await page.click('button:has-text("Save settings")');
  const s2 = await page.evaluate(() => [S.me, S.portfolio]);
  ok(s2[0] === 'Amin U' && s2[1] === 'https://aminullah.example/portfolio', 'settings persisted + portfolio url fixed');
  await page.fill('#s_rules', '[{"label":"x","match":"(","weight":1,"angle":"a"}]'); await page.click('button:has-text("Save settings")');
  ok((await page.evaluate(() => S.rules.length)) === 5, 'invalid regex in rules rejected');

  // template rendering drops lines with empty variables
  const t = await page.evaluate(() => { S.portfolio = ''; const x = L().find(l => l.name === 'Dyecode Craft'); return renderTpl('proof', x); });
  ok(!t.includes('{') && !t.includes('sites we\'ve built'), 'empty {portfolio} line dropped');

  // XSS: hostile names never execute
  await page.evaluate(() => { addLeads([newLead({ name: '<img src=x onerror="window.__xss=1">', phone: '9876543299', mapsUrl: 'javascript:alert(1)' })]); go('leads'); A.open(L().at(-1).id); });
  ok(await page.evaluate(() => !window.__xss), 'hostile name is escaped');
  ok(await page.locator('a[href^="javascript:"]').count() === 0, 'javascript: maps url not rendered as link');
  await page.evaluate(() => closeModal());

  // persistence
  await page.reload();
  ok(await page.evaluate(() => L().length) === 16, 'data survives reload');

  // legacy migration (v8 key)
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); await p2.addInitScript(() => { window.open = () => null; });
  await p2.goto(URL);
  await p2.evaluate(() => { localStorage.clear(); localStorage.setItem('arr_lead_engine_v8', JSON.stringify([{ id: 'L1', name: 'Old Co', phone: '+918667849698', status: 'Follow-up 1', score: 90, created: '2025-01-01T00:00:00Z', activities: [{ type: 'Outreach Sent', at: '2025-01-02T00:00:00Z' }, { type: 'Response Received', at: '2025-01-03T00:00:00Z' }], nextActionDate: '2025-01-05T00:00:00Z' }])); });
  await p2.reload();
  const mig = await p2.evaluate(() => { const x = L()[0]; return [L().length, x.status, x.peak, x.activities.map(a => a.type).join()]; });
  ok(mig[0] === 1 && mig[1] === 'Contacted' && mig[2] === 3 && mig[3].includes('Message Sent') && mig[3].includes('Reply'), 'v8 data migrated: ' + JSON.stringify(mig));

  // cloud sync with mocked Supabase: merge newer wins, tombstones, push changed only
  const p3 = await (await browser.newContext()).newPage();
  await p3.goto(URL);
  const sync = await p3.evaluate(async () => {
    const remote = [{ id: 'R1', data: { id: 'R1', name: 'Remote One', phone: '+919999999999', updated: '2030-01-01T00:00:00.000Z', activities: [] }, updated_at: '2030-01-01T00:00:00.000Z' }];
    const posts = [];
    window.fetch = async (u, o = {}) => {
      if (o.method === 'POST') { posts.push(JSON.parse(o.body)); return new Response(null, { status: 204 }); }
      return new Response(JSON.stringify(remote), { status: 200 });
    };
    S.cloud = { url: 'https://x.supabase.co', key: 'k', email: 'e', session: { access: 'a', refresh: 'r', exp: Date.now() + 1e6 } };
    db.push(newLead({ name: 'Local One', phone: '+918888888888' }));
    const r1 = await cloudSync();
    const n1 = L().map(l => l.name).sort();
    const r2 = await cloudSync();
    return { r1, r2, n1, posted: posts.map(p => p.map(x => x.data.name)) };
  });
  ok(sync.n1.join() === 'Local One,Remote One' && sync.r1.pulled === 1 && sync.r1.pushed >= 1, 'sync pulls remote + pushes local: ' + JSON.stringify(sync.r1));
  ok(sync.r2.pushed === 0, 'second sync pushes nothing new');

  // B2B: add via form, research with a mocked backend, confirm a sent email
  const b2b = await page.evaluate(async () => {
    A.add(); $('#n_kind').value = 'b2b'; $('#n_kind').dispatchEvent(new Event('change'));
    const shown = getComputedStyle(document.querySelector('.b2bonly')).display !== 'none';
    $('#n_name').value = 'Gulf MEP LLC'; $('#n_web').value = 'gulfmep.example'; $('#n_email').value = 'info@gulfmep.example';
    $('#n_contact').value = 'Sara'; $('#n_role').value = 'Electrical Design Lead'; $('#n_region').value = 'UAE';
    A.saveNew();
    const l = L().find(x => x.name === 'Gulf MEP LLC');
    const inQueue = buildQueue().fresh.some(x => x.id === l.id);
    let sentBody; S.backend = 'http://x'; const f = window.fetch;
    window.fetch = async (u, o) => { sentBody = { url: u, ...JSON.parse(o.body) }; return new Response(JSON.stringify({ research: {
      summary: 'MEP contractor <b>x</b>', signals: [{ fact: 'Won DC fit-out', source_url: 'https://n.example/a' }, { fact: 'bad link', source_url: 'javascript:alert(1)' }],
      buyer_role: 'Electrical lead', recommended_offer: 'design_kit', offer_reason: 'DC work', confidence: 'medium', do_not_contact: false, do_not_contact_reason: '',
      email_subject: 'Your data hall', email_body: 'Hi Sara, ...', linkedin_note: 'Hi Sara', follow_up_email: 'One more thing', open_questions: ['Confirm contact'],
      sources: [{ url: 'https://n.example/a', title: 'News' }], notes: 'COMPANY ...', warnings: [], cost: { usd: 0.051, searches: 3 }, monthSpend: 0.4, monthBudget: 10, models: {}, at: '' } }), { status: 200 }); };
    A.open(l.id); await A.research(l.id); window.fetch = f; S.backend = '';
    const card = $('#mbox').innerHTML;
    const r = { shown, inQueue, url: sentBody.url, sentLead: sentBody.lead, sender: sentBody.sender, offerShown: card.includes('AI Data Centre Design Kit'),
      escaped: !card.includes('<b>x</b>'), noJsLink: !card.includes('javascript:'), draft: $('#rs_body').value, action1: byId(l.id).nextAction };
    A.sentB2B(l.id, 'Email', 'ai_email', 'rs_body');
    const after = byId(l.id);
    return { ...r, status: after.status, next: after.nextAction, logged: after.activities.filter(a => a.type === 'Message Sent').map(a => a.channel + ':' + a.text.split('\n')[0]) };
  });
  ok(b2b.shown && b2b.inQueue, 'B2B add form shows extra fields; B2B lead without phone reaches Today');
  ok(b2b.url === 'http://x/api/research' && b2b.sentLead.contact === 'Sara' && b2b.sentLead.region === 'UAE' && b2b.sender.name, 'research request carries lead + sender');
  ok(b2b.offerShown && b2b.escaped && b2b.noJsLink && b2b.draft === 'Hi Sara, ...' && b2b.action1 === 'Review drafts and send', 'research card renders safely: ' + JSON.stringify(b2b));
  ok(b2b.status === 'Contacted' && b2b.next === 'Send follow-up email' && b2b.logged.join() === 'Email:Your data hall', 'confirming a sent email logs it and schedules follow-up');

  // mobile viewport renders bottom nav
  const p4 = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage(); await p4.goto(URL);
  ok(await p4.locator('.mobilenav').isVisible() && !(await p4.locator('.side').isVisible()), 'mobile layout: bottom nav');
  const overflow = await p4.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  ok(!overflow, 'no horizontal page overflow on phone');

  ok(errors.length === 0, 'no console/page errors ' + errors.join(' | '));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
