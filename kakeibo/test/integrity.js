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
      window.restoreVersion = dataVersion;
    });
    await p.setInputFiles('input[onchange*="onRestoreFile"]', { name: 'bk.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await p.waitForSelector('#restore-merge');
    await p.evaluate(() => { window.restoreQuestion = document.getElementById('modal-box').textContent; });
    await p.click('#restore-merge');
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

  {
    const cardPage = await fresh();
    const card = { id: 'oldcard', name: '復元カード', initial: 0, card: true, closingDay: 31, payDay: 10, payOffset: 1, payFrom: '2024-01', payAccount: '銀行口座' };
    const data = { accounts: [card], entries: [
      { id: 'buy', date: '2024-01-05', type: 'expense', category: '食費', account: card.name, amount: 500 },
      { id: 'p-oldcard-2024-01', date: '2024-02-10', type: 'transfer', account: card.payAccount, toAccount: card.name, amount: 500, autoPay: 'oldcard:2024-01' }
    ] };
    await cardPage.evaluate(a => { db.accounts.push({ ...a, id: 'newcard' }); saveDb(true); }, card);
    await merge(cardPage, data);
    await merge(cardPage, data);
    await cardPage.reload();
    check('同名カードの別IDを追加復元しても引き落としは1件で、再追加・再起動でも残高が一致', await cardPage.evaluate(() =>
      db.entries.length === 2 && db.entries.some(e => e.autoPay === 'newcard:2024-01' && e.id === 'p-newcard-2024-01') &&
      accountBalance('銀行口座') === -500 && accountBalance('復元カード') === 0));
    check('同名カードで締め日が異なる追加復元は、端末のデータを変更する前に中止', await cardPage.evaluate(d => {
      const before = JSON.stringify(db), original = window.alert;
      let warned = false;
      window.alert = m => { warned = m.includes('カード設定'); };
      try {
        d.accounts[0].closingDay = 15;
        return !prepareBackupAccounts(normalizeDb(d)) && warned && JSON.stringify(db) === before;
      } finally { window.alert = original; }
    }, data));
    await cardPage.context().close();
  }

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

  // 実際にダウンロードしたファイルを選び直し、復元を途中でやめた場合も確認する。
  const p = await fresh();
  await p.setViewportSize({ width: 360, height: 640 });
  await p.click('#bulk-top-btn');
  await p.fill('#b-amount-0', '777');
  await p.evaluate(() => { window.confirm = () => false; });
  await p.click('.modal-close');
  await p.keyboard.press('Escape');
  check('一覧入力の×・Escで破棄を断ったら入力は残る', await p.isVisible('#modal.open') && await p.inputValue('#b-amount-0') === '777');
  await p.evaluate(() => { closeModal(); window.alert = m => { window.warning = m; }; });
  const selectBackup = async (page, data) => {
    await page.evaluate(() => { showView('settings'); window.warning = ''; });
    await page.setInputFiles('input[onchange*="onRestoreFile"]', {
      name: '家計簿テスト.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
    });
    await page.waitForFunction(() => window.warning || document.querySelector('#modal.open #restore-merge'));
  };
  const testEntry = { id: 'ok', type: 'expense', amount: 500, date: '2024-01-01' };
  await add(p, 321);
  const original = await p.evaluate(() => savedRaw);
  for (const [name, e] of [['0円', { id: 'bad', amount: 0 }], ['存在しない日付', { id: 'bad', date: '2024-02-30' }], ['重複ID', {}]]) {
    await selectBackup(p, { entries: [testEntry, { ...testEntry, ...e }] });
    check('復元: ' + name + 'の明細を含むファイルは一部だけ取り込まず中止', await p.evaluate(raw =>
      window.warning.includes('復元は行っていません') && localStorage.getItem(STORAGE_KEY) === raw && db.entries.length === 1, original));
  }
  const other = { entries: [testEntry] };
  await selectBackup(p, other);
  await p.click('#restore-replace'); // 最終確認でキャンセル
  check('置き換えの最終確認を断っても追加されない', await p.isVisible('#restore-cancel') && await amounts(p) === '321');
  await p.click('#restore-cancel');
  await selectBackup(p, other);
  await p.goBack();
  await p.waitForSelector('#modal.open', { state: 'hidden' });
  check('復元: キャンセル・Androidの戻るで明細も端末の保存内容も不変', await p.evaluate(raw =>
    !ui.restore && db.entries.length === 1 && localStorage.getItem(STORAGE_KEY) === raw, original));
  await selectBackup(p, other);
  await p.evaluate(() => { db.entries[0].amount = 456; saveDb(true); });
  await p.click('#restore-merge');
  check('復元: 確認中に変わったデータを保護', await amounts(p) === '456' && await p.evaluate(() => window.warning.includes('更新')));
  await selectBackup(p, other);
  await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('容量不足'); }; });
  await p.click('#restore-merge');
  check('復元: 保存に失敗したら追加を取り消し、成功表示を出さない', await p.evaluate(() =>
    db.entries.length === 1 && window.warning.includes('保存できません') && !document.getElementById('toast').textContent.includes('追加しました')));
  await p.context().close();

  const locked = await fresh();
  const rollback = await locked.evaluate(async () => {
    openPinModal('set');
    document.getElementById('m-p-new').value = document.getElementById('m-p-new2').value = '24681357';
    await savePin('set');
    openPinModal('encrypt');
    document.getElementById('m-p-cur').value = '24681357';
    document.getElementById('m-p-confirm').value = '暗号化';
    await savePin('encrypt');
    const write = writeMain;
    let warned = false;
    window.alert = () => { warned = true; };
    writeMain = () => false;
    db.budgets.total = 7500;
    saveDb(true); await writeChain;
    writeMain = write;
    const kept = warned && db.settings.encrypt && db.budgets.total === 0;
    db.budgets.total = 8000;
    saveDb(true); await writeChain;
    return kept && isEnvelope(readRaw());
  });
  check('暗号化直後に保存失敗しても次の保存で暗号化を維持', rollback);
  await locked.reload();
  await locked.fill('#lock-pin', '24681357'); await locked.click('#lock button');
  await locked.waitForSelector('#lock.open', { state: 'hidden' });
  check('保存再試行後も再起動して暗証番号で予算を復元できる', await locked.evaluate(() => db.settings.encrypt && db.budgets.total === 8000));
  await locked.context().close();

  const trial = await mock.start(0);
  try {
    const local = await fresh(), remote = await fresh();
    const sync = page => page.evaluate(() => syncNow(true));
    for (const page of [local, remote]) await page.evaluate(port => {
      Object.assign(db.settings.sync, { url: 'http://127.0.0.1:' + port + '/exec', key: 'testkey', auto: false });
      window.alert = m => { window.warning = m; };
      saveDb(true);
    }, trial.server.address().port);
    await local.evaluate(() => {
      db.entries = [321, 1234, 250, 300, 300].map((amount, i) => sanitizeEntry({ id: 'ex' + i, date: todayStr(), type: 'expense', amount, receiptId: i >= 2 ? 'rc' : '' }));
      saveDb(true); showView('settings');
    });
    await sync(local);
    await remote.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v) {
        if (k === STORAGE_KEY) throw new Error('容量不足');
        return write.call(this, k, v);
      };
      window.unblock = () => { Storage.prototype.setItem = write; };
    });
    await sync(remote);
    check('同期: 受信内容の保存失敗で同期済み扱いにしない', await remote.evaluate(async () =>
      window.warning.includes('保存できません') && !db.entries.length && !Object.keys((await loadSnap()).entries).length));
    await remote.evaluate(() => window.unblock());
    await sync(remote); await sync(local);
    check('同期: 容量回復後に再受信しても他端末の明細が消えない', await amounts(remote) === '250,300,300,321,1234' && await amounts(local) === await amounts(remote));
    await remote.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v) {
        if (k === SNAP_KEY) throw new Error('容量不足');
        return write.call(this, k, v);
      };
      window.unblock = () => { Storage.prototype.setItem = write; };
    });
    await sync(remote);
    check('同期: 差分の保存に失敗したら成功と表示せず再同期を案内', await remote.evaluate(() => db.settings.sync.lastResult.includes('再同期')));
    await remote.evaluate(() => window.unblock());
    await sync(remote);
    check('同期: 差分の保存を再試行しても明細が増えず同期完了', await remote.evaluate(() => db.entries.length === 5 && db.settings.sync.lastResult === 'ok'));
    const [download] = await Promise.all([local.waitForEvent('download'), local.evaluate(() => exportJson())]);
    await add(local, 999);
    await sync(local); await sync(remote);
    await local.setViewportSize({ width: 360, height: 640 });
    await local.evaluate(() => showView('settings'));
    await local.setInputFiles('input[onchange*="onRestoreFile"]', await download.path());
    await local.waitForSelector('#restore-replace');
    check('復元: 360pxでも現在6件・バックアップ5件の件数と全期間の金額を確認できる', await local.evaluate(() => {
      const box = document.getElementById('modal-box');
      return box.scrollWidth <= box.clientWidth && box.textContent.includes('6件 ／ 支出 ¥3,404') && box.textContent.includes('5件 ／ 支出 ¥2,405');
    }));
    await local.click('#restore-replace');
    await sync(local); await sync(remote);
    check('復元: 同期後に追加した999円だけ消え、両端末で5件・2,405円に戻る', await amounts(remote) === '250,300,300,321,1234' && await amounts(local) === await amounts(remote));
    await local.evaluate(() => openEdit('ex2'));
    await remote.evaluate(() => { db.entries.find(e => e.id === 'ex2').amount = 888; saveDb(true); });
    await sync(remote); await sync(local);
    await local.click('#modal-box button:has-text("保存する")');
    check('編集中に他端末で変わった明細を古い画面から上書きしない', await local.evaluate(() => window.warning.includes('編集中') && db.entries.find(e => e.id === 'ex2').amount === 888));
    await local.click('#modal-box button:has-text("この明細を削除")');
    await local.click('#modal-box button:has-text("まとめて削除")');
    check('同期で変わった明細を古い画面から単独・レシート一括で削除しない', await amounts(local) === '300,300,321,888,1234');
    check('復元と同期の追加テストでJSエラーなし', ![...p.errors, ...local.errors, ...remote.errors].length, [...p.errors, ...local.errors, ...remote.errors].join(' / '));
    await local.context().close(); await remote.context().close();
  } finally { trial.server.close(); }
};
