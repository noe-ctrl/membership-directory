/**
 * ふたり用の機能（名前・払った人・登録した人・負担割合・招待）のテスト
 *   node futari/test/couple.js      SHOTS=1 でスクリーンショットを futari/test/shots/ に保存
 */
const fs = require('fs'), path = require('path'), http = require('http');
const mock = require('./mock-gas');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), PORT = 8785, GAS = 8786;
const SHOTS = process.env.SHOTS ? path.join(__dirname, 'shots') : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
let ng = 0, n = 0;
const check = (label, ok, extra) => { n++; if (!ok) ng++; console.log((ok ? '  OK  ' : '  NG  ') + label + (ok || extra === undefined ? '' : '  |  ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)))); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const text = async (p, s) => ((await p.textContent(s)) || '').replace(/\s+/g, ' ');

(async () => {
  const srv = http.createServer((req, res) => {
    const f = path.join(ROOT, req.url.split('?')[0].slice(1) || 'index.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
  const gas = await mock.start(GAS);
  const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
  const phone = async (opts) => {
    const ctx = await browser.newContext(Object.assign({}, devices['Pixel 7'], { locale: 'ja-JP', serviceWorkers: 'block' }, opts)), p = await ctx.newPage(); p.setDefaultTimeout(8000);
    p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept(d.defaultValue()));
    await p.goto('http://127.0.0.1:' + PORT + '/index.html'); await p.waitForSelector('#view-input.active'); return p;
  };
  const shot = (p, name, full) => SHOTS ? p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: !!full }) : null;
  const add = async (p, cat, amount, payer) => {
    await p.click('[data-view=input]'); await p.evaluate(c => pickCat(c), cat);
    if (payer !== undefined) await p.click('#in-persons .chip:has-text("' + payer + '")');
    await p.fill('#in-amount', String(amount)); await p.click('#save-btn'); await wait(60);
  };
  const last = p => p.evaluate(() => { const e = db.entries[db.entries.length - 1]; return { person: e.person, by: e.by, amount: e.amount }; });
  const sync = async p => { await p.evaluate(() => syncNow(true)); await p.waitForFunction(() => !syncing); };
  try {
    // ── 夫のスマホ: 名前の登録と入力 ──
    const a = await phone();
    await shot(a, '1-start');
    await a.click('text=この名前で始める');
    check('名前が空なら始めない', await a.evaluate(() => db.members.length === 0));
    await a.fill('#cs-me', '夫'); await a.fill('#cs-other', '妻'); await a.click('text=この名前で始める');
    check('2人の名前と、このスマホの人が決まる', await a.evaluate(() => db.members.join() === '夫,妻' && meName() === '夫') && !(await text(a, '#couple-setup')).trim());
    check('払った人の初期値は自分', (await text(a, '#in-persons .chip.on')).includes('夫'));
    await add(a, '食費', 6000);
    let e = await last(a); check('自分の支払い: 払った人も登録した人も夫', e.person === '夫' && e.by === '夫', e);
    await add(a, '食費', 2000, '妻');
    e = await last(a); check('代理の入力: 払った人は妻、登録した人は夫', e.person === '妻' && e.by === '夫', e);
    check('次の入力は自分に戻る', (await text(a, '#in-persons .chip.on')).includes('夫'));
    await add(a, '住居費', 500, '共通');
    e = await last(a); check('共通・その他は払った人なし', !e.person && e.by === '夫', e);
    const row = await text(a, '#day-entries .entry:has-text("2,000")');
    check('明細に払った人と登録した人が出る', row.includes('妻が支払い') && row.includes('登録: 夫'), row);

    // ── 負担割合 ──
    await a.click('[data-view=report]');
    let card = await text(a, '#couple-card');
    check('割合 75% : 25%、共通は計算に入れない', card.includes('夫75%¥6,000') && card.includes('妻25%¥2,000') && card.includes('¥500 は、割合の計算に入れていません'), card);
    check('割合の端数は合わせて100%になる', await a.evaluate(() => { const t = coupleTotals([{ type: 'expense', person: '夫', amount: 1 }, { type: 'expense', person: '妻', amount: 2 }, { type: 'income', person: '夫', amount: 999 }]); return t.pct.join() === '33,67'; }));
    await a.click('#rep-year'); card = await text(a, '#couple-card');
    check('年間の割合と月ごとの割合', card.includes('年の負担割合') && card.includes('月ごとの割合') && card.includes('75%'), card);
    await a.click('#rep-month');

    // ── 定期収支 ──
    await a.evaluate(() => { openRecurring(); });
    check('定期収支の払った人の初期値は自分', await a.inputValue('#m-r-person') === '夫');
    await a.selectOption('#m-r-cat', '住居費'); await a.fill('#m-r-amount', '80000'); await a.fill('#m-r-day', '1'); await a.selectOption('#m-r-person', '妻');
    await a.click('#modal-box button:has-text("保存する")'); await wait(80);
    e = await last(a); check('定期収支は払った人つきで自動入力され、登録した人は付かない', e.amount === 80000 && e.person === '妻' && !e.by, e);
    await a.click('[data-view=list]');
    check('自動入力と表示', (await text(a, '#list-body .entry:has-text("80,000")')).includes('自動入力'));

    // ── 一覧入力・レシート・編集 ──
    await a.evaluate(() => { showView('input'); openBulk(); }); await a.fill('#b-amount-0', '300'); await a.evaluate(() => saveBulk());
    e = await last(a); check('一覧入力にも登録した人が付く', e.person === '夫' && e.by === '夫', e);
    await a.evaluate(() => { showView('input'); openReceipt(); }); await a.fill('#rc-amt-0', '700'); await a.click('button:has-text("まとめて保存する")');
    e = await last(a); check('レシートにも登録した人が付く', e.person === '夫' && e.by === '夫', e);

    // ── 妻のスマホ: 招待コードで参加 ──
    check('同期の前は招待できない', await a.evaluate(() => { openInvite(); return !document.getElementById('modal').classList.contains('open'); }));
    await a.evaluate(u => { Object.assign(db.settings.sync, { url: u, key: 'testkey' }); saveDb(true); }, 'http://127.0.0.1:' + GAS + '/exec');
    await sync(a);
    await a.evaluate(() => openInvite());
    const code = await a.inputValue('#m-inv'); await a.evaluate(() => closeModal());
    check('招待コードを作れる', /^FUTARI1\./.test(code), code);
    const b = await phone();
    check('関係のない接続先の招待コードは断る', await b.evaluate(() => parseInvite('FUTARI1.' + btoa(JSON.stringify({ u: 'https://example.com/exec', k: 'x' }))) === null && parseInvite('abc') === null));
    await b.click('text=相手から招待コードをもらった'); await b.fill('#m-join', '家計簿はこちら\n' + code); await b.click('#join-btn');
    await b.waitForSelector('text=このスマホを使うのは、どちらですか？');
    await shot(b, '2-who');
    await b.click('#couple-setup .chip:has-text("妻")');
    check('参加すると明細と名前が届き、自分を選べる', await b.evaluate(() => meName() === '妻' && db.entries.length === 6 && db.members.join() === '夫,妻'));
    check('届いた明細の登録した人は夫のまま', await b.evaluate(() => db.entries.filter(x => x.by === '夫').length === 5));
    await add(b, '日用品', 3000); await sync(b); await sync(a);
    check('妻の入力が夫に届き、登録した人は妻', await a.evaluate(() => { const x = db.entries.find(y => y.amount === 3000); return !!x && x.person === '妻' && x.by === '妻'; }));
    await a.evaluate(() => { const x = db.entries.find(y => y.amount === 3000); openEdit(x.id); });
    check('編集画面に登録した人', (await text(a, '#m-e-by')).includes('妻'));
    await a.fill('#m-e-amount', '3100'); await a.click('#modal-box button:has-text("保存する")'); await wait(80);
    check('夫が直しても、登録した人は妻のまま', await a.evaluate(() => db.entries.find(y => y.amount === 3100).by === '妻'));
    await b.evaluate(() => { const r = db.entries.find(x => x.receiptId); openReceiptEdit(r.receiptId); }); await b.fill('#rc-amt-0', '710'); await b.click('button:has-text("レシートを保存し直す")');
    check('妻がレシートを直しても、登録した人は夫のまま', await b.evaluate(() => db.entries.find(y => y.amount === 710).by === '夫'));
    await sync(a); await sync(b); await sync(a);
    const same = p => p.evaluate(() => JSON.stringify(db.entries.map(x => [x.id, x.amount, x.person, x.by]).sort()));
    check('2台の内容が一致', await same(a) === await same(b));
    await a.click('[data-view=list]'); await a.evaluate(() => { ui.filterOpen = true; renderFilterPanel(); }); await a.selectOption('#f-by', '妻');
    check('登録した人で絞り込める', await a.$$eval('#list-body .entry', l => l.length) === 1);
    await a.evaluate(() => { clearFilter(); toggleFilter(); });

    // ── 名前の変更 ──
    await a.evaluate(() => { window.prompt = () => 'はなこ'; renameMember(1); }); await sync(a); await sync(b);
    check('名前の変更が相手に届き、このスマホの人は保たれる', await b.evaluate(() => meName() === 'はなこ' && !db.entries.some(x => x.person === '妻' || x.by === '妻')), await b.evaluate(() => [db.members, db.settings.me]));
    await sync(a); check('変更後も2台の内容が一致', await same(a) === await same(b));

    // ── 2人が別々に名前を登録してから、つないだ場合 ──
    const c = await phone();
    await c.fill('#cs-me', 'はなこ'); await c.fill('#cs-other', '夫'); await c.click('text=この名前で始める');
    await c.evaluate(k => { const i = parseInvite(k); Object.assign(db.settings.sync, { url: i.url, key: i.key }); saveDb(true); }, code); await sync(c);
    check('並び順が逆でも自分は変わらない', await c.evaluate(() => meName() === 'はなこ' && db.settings.me === 1));
    const d = await phone();
    await d.fill('#cs-me', '花子'); await d.fill('#cs-other', 'だんな'); await d.click('text=この名前で始める'); await add(d, '交通費', 220);
    await d.evaluate(k => { const i = parseInvite(k); Object.assign(db.settings.sync, { url: i.url, key: i.key }); saveDb(true); }, code); await sync(d);
    await d.click('[data-view=input]'); await d.click('#couple-setup .chip:has-text("はなこ")');
    check('違う名前で入力していた分も、選び直すとそろう', await d.evaluate(() => { const x = db.entries.find(y => y.amount === 220); return x.person === 'はなこ' && x.by === 'はなこ'; }));

    // ── 保存と復元 ──
    await a.reload(); await a.waitForSelector('#view-input.active');
    check('再起動しても、このスマホの人と登録した人が残る', await a.evaluate(() => meName() === '夫' && db.entries.filter(x => x.by).length >= 6));
    check('バックアップに登録した人が入る', await a.evaluate(() => JSON.parse(backupJson()).entries.some(x => x.by === 'はなこ')));

    // 今までの家計簿アプリの形式（app なし）の送信は、シート側でも断る
    const res = await fetch('http://127.0.0.1:' + GAS + '/exec', { method: 'POST', body: JSON.stringify({ key: 'testkey', since: 0, entries: [{ id: 'x1', date: '2026-01-01', amount: 1 }] }) }).then(r => r.json());
    check('今までの家計簿からの送信はシート側で断る', res.ok === false && /専用/.test(res.error), res);

    // ── 表示（長い名前・暗い画面・はみ出し） ──
    for (const scheme of ['light', 'dark']) {
      const s = await phone({ colorScheme: scheme, viewport: { width: 360, height: 780 } });
      await s.evaluate(() => {
        db.members = ['夫', '妻']; db.settings.me = 0; ui.entryPerson = undefined; const t = todayStr(), mk = (category, amount, person, by, item) => db.entries.push({ id: uid(), date: t, type: 'expense', category, item: item || '', amount, memo: '', account: '現金', person, by });
        mk('住居費', 90000, '夫', '夫', '家賃'); mk('食費', 32400, '妻', '妻', 'スーパー'); mk('食費', 8600, '夫', '夫', '外食'); mk('水道光熱費', 14200, '妻', '夫', '電気'); mk('日用品', 6800, '妻', '妻'); mk('交通費', 5000, undefined, '夫'); saveDb(true); render();
      });
      const over = async (v, tag) => { await s.click('[data-view=' + v + ']'); await wait(80); await shot(s, (tag || '3') + '-' + v + '-' + scheme); return s.evaluate(() => document.documentElement.scrollWidth <= innerWidth); };
      check(scheme + ': 各画面が横にはみ出さない', await over('input') && await over('list') && await over('report'));
      await s.evaluate(() => { db.members = ['とてもながいなまえのひとですよね二十文字', 'もうひとりのながいなまえのひと二十文字'].map(x => x.slice(0, 20)); db.entries.forEach((x, i) => { x.person = db.members[i % 2]; x.by = db.members[0]; }); render(); });
      check(scheme + ': 長い名前でもはみ出さない', await over('input', '4') && await over('list', '4') && await over('report', '4'));
      check(scheme + ': JSエラーなし', !s.errs.length, s.errs); await s.context().close();
    }
    const errs = [a, b, c, d].flatMap(p => p.errs); check('JSエラーなし', !errs.length, errs);
  } finally { await browser.close(); srv.close(); gas.server.close(); }
  console.log('\n' + (n - ng) + ' / ' + n + ' passed'); process.exit(ng ? 1 : 0);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
