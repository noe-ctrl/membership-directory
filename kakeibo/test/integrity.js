// e2e.js から実行。既存の同期データを使わず、端末と擬似GASをテストごとに分離する。
const mock = require('./mock-gas');

module.exports = async function integrityTests({ browser, newPage, check, pixel }) {
  const fresh = () => newPage(browser, pixel);
  const amounts = p => p.evaluate(() => JSON.parse(localStorage.getItem('kakeibo.v1')).entries.map(e => e.amount).sort((a, b) => a - b).join(','));
  async function add(p, amount) {
    await p.evaluate(() => { showView('input'); pickCat('食費'); });
    await p.fill('#in-amount', String(amount));
    await p.click('#save-btn');
  }
  const a = await fresh(), b = await a.context().newPage();
  const appUrl = a.url();
  await b.goto(appUrl);
  await add(a, 110); await add(b, 220);
  check('同じブラウザの2タブで連続入力しても両方残る', await amounts(a) === '110,220');
  const blocked = await a.evaluate(() => {
    let message = '';
    window.alert = m => { message = m; };
    db.entries = [];
    return !saveDb() && message.includes('別の画面');
  });
  check('古いタブの削除は警告して保存を止める', blocked && await amounts(a) === '110,220');
  await a.context().close();

  const c = await fresh();
  const bills = await c.evaluate(() => {
    db.accounts.push({ id: 'card', name: 'カードA', initial: 0, card: true, closingDay: 31, payDay: 31, payOffset: 1, payFrom: '2024-01', payAccount: '銀行口座' });
    db.entries.push({ id: 'only', date: '2024-01-31', account: 'カードA', type: 'expense', category: '食費', amount: 1200, item: '', memo: '' });
    saveDb(); showView('list');
    const due = db.entries.find(e => e.autoPay);
    deleteEntry('only');
    return due && due.date === '2024-02-29' && due.amount === 1200;
  });
  await c.reload();
  check('最後のカード利用を削除すると引き落としも消え、再起動後も両口座が一致', bills && await c.evaluate(() =>
    !db.entries.length && accountBalance('銀行口座') === 0 && accountBalance('カードA') === 0));
  const imported = await c.evaluate(() => {
    function load(lines) {
      const rows = parseCsv('日付,収支,分類,項目,金額,口座,振替先,店名,使った人,事業区分\n' + lines);
      importState = { rows, map: guessColumns(rows[0]), hasHeader: true, typeMode: 'column', skipDup: true };
      const n = buildImportEntries().bad.length;
      runImport();
      return n;
    }
    const buy = '2024/2/29,支出,食費,米,1200,';
    for (const suffix of ['現金,,店A', '銀行口座,,店A', '現金,,店B', '現金,,店A,父', '現金,,店A,,会社', '現金,,店A']) load(buy + suffix);
    const tr = '2024/2/29,振替,振替,項目,500,';
    const bad = load(['現金,', ',銀行口座', '現金,現金', '現金,銀行口座'].map(s => tr + s).join('\n'));
    return { bad, count: db.entries.length, cash: accountBalance('現金'), bank: accountBalance('銀行口座') };
  });
  check('CSVは口座・店・人・事業を区別し、同じ明細だけ除外', imported.count === 6, JSON.stringify(imported));
  check('CSVは不正な振替3件を除外し、正しい振替だけを反映', imported.bad === 3 && imported.cash === -5300 && imported.bank === -700, JSON.stringify(imported));
  async function merge(p, data) {
    await p.evaluate(() => {
      showView('settings');
      window.confirm = m => { window.restoreQuestion = m; return false; };
      window.restoreVersion = dataVersion;
    });
    await p.setInputFiles('input[onchange*="onRestoreFile"]', { name: 'bk.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await p.waitForFunction(() => dataVersion > window.restoreVersion);
  }
  const backup = await c.evaluate(() => JSON.parse(backupJson()));
  backup.entries.push({ ...backup.entries[0], id: 'extra', store: '店C', account: '銀行口座' });
  await merge(c, backup);
  check('JSON追加は別店舗・別口座の明細を残し、元のIDを重複させない', await c.evaluate(() => db.entries.length === 7 && db.entries.some(e => e.id === 'extra')));
  backup.entries.push({ ...backup.entries[0], id: 'second' });
  await merge(c, backup);
  await merge(c, backup);
  check('JSON追加は同じ内容の2件目を保持し、再追加では増やさない', await c.evaluate(() => db.entries.length === 8 && db.entries.some(e => e.id === 'second')));
  await c.context().close();

  const r = await fresh();
  await r.evaluate(() => { db.diary['2024-01-01'] = { t: '日記本文' }; saveDb(); });
  await r.reload();
  await merge(r, { entries: [] });
  check('明細0件でも復元方法を確認し、追加で日記を残す', await r.evaluate(() => /置き換え/.test(window.restoreQuestion) && db.diary['2024-01-01']?.t === '日記本文'));
  check('OCRは消費税合計を除外し、税込合計を読む', await r.evaluate(() =>
    ['合計', '税込合計'].every(t => parseReceiptText('牛乳 108\n消費税合計 8\n' + t + ' 108').total === 108)));
  await r.evaluate(() => { showView('input'); openReceipt(); addReceiptLine(false); });
  await r.locator('.rc-amt').nth(0).fill('300');
  await r.locator('.rc-amt').nth(1).fill('100');
  await r.evaluate(() => { saveReceipt(); openEdit(db.entries[1].id); });
  await r.selectOption('#m-e-type', 'income');
  check('レシートの個別明細を収入に変更後、全体編集で支出に戻らない', await r.evaluate(() => {
    saveEdit(db.entries[1].id);
    openReceiptEdit(db.entries[0].receiptId); saveReceipt();
    return db.entries.length === 2 && db.entries.some(e => e.type === 'income' && !e.receiptId && e.amount === 100);
  }));
  check('編集中に同期で変わったレシートは古い内容で保存しない', await r.evaluate(() => {
    const e = db.entries.find(e => e.receiptId);
    openReceiptEdit(e.receiptId);
    e.amount = 400; saveDb(true);
    let warned = false;
    window.alert = () => { warned = true; };
    saveReceipt();
    return warned && db.entries.some(x => x.id === e.id && x.amount === 400);
  }));
  const ctx = r.context();
  await r.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await caches.open('other-app-test'); await caches.open('kakeibo-v1');
    await reg.unregister();
  });
  await r.close();
  const w = await ctx.newPage();
  await w.goto(appUrl);
  await w.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await w.waitForFunction(async () => !(await caches.has('kakeibo-v1')));
  check('SW更新は家計簿の旧版だけを削除', await w.evaluate(() => caches.has('other-app-test')));
  await ctx.close();

  const { server } = await mock.start(0);
  try {
    const x = await fresh(), y = await fresh();
    for (const p of [x, y]) await p.evaluate(port => {
      Object.assign(db.settings.sync, { url: 'http://127.0.0.1:' + port + '/exec', key: 'testkey', auto: false });
    }, server.address().port);
    const sync = p => p.evaluate(() => syncNow(true));
    async function receipt(p, n) {
      await p.evaluate(() => db.entries.length ? openReceiptEdit(db.entries[0].receiptId) : openReceipt());
      await p.locator('.rc-amt').first().fill(String(n));
      await p.evaluate(() => saveReceipt());
    }
    await receipt(x, 100); await sync(x); await sync(y);
    const id = await x.evaluate(() => db.entries[0].id);
    await receipt(x, 120); await receipt(y, 130);
    await sync(x); await sync(y); await sync(x); await sync(y);
    check('2端末のレシート競合は先に同期した1件だけを同じIDで保持', await amounts(x) === '120' && await amounts(y) === '120' && await y.evaluate(id => db.entries[0].id === id, id));
    await y.evaluate(() => { db.settings.sync.auto = true; });
    await y.context().setOffline(true);
    await add(y, 550);
    await y.waitForFunction(() => db.settings.sync.lastResult.startsWith('エラー'));
    await y.context().setOffline(false);
    await y.waitForFunction(() => db.settings.sync.lastResult === 'ok');
    await sync(x);
    check('オンライン復帰で未送信の明細を自動送信', await amounts(x) === '120,550');
    await x.context().close(); await y.context().close();
  } finally { server.close(); }
};
