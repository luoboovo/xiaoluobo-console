// 授权助手界面：签发授权 / 客户列表 / 收费功能 / 钥匙。
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], api = window.licenseTool;
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const message = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  function toast(text, error = false) { const el = $('#toast'); el.textContent = text; el.className = 'toast' + (error ? ' error' : ''); el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, error ? 5000 : 2600); }
  const guard = work => async event => { try { await work(event); } catch (error) { toast(message(error), true); } };
  let state = null, online = null, paidDraft = [];
  const nameOf = id => state.features.find(f => f.id === id)?.name || id;

  // —— 标签页 ——
  function show(tab) {
    for (const button of $$('.tab')) button.classList.toggle('active', button.dataset.tab === tab);
    for (const panel of $$('.panel')) panel.hidden = panel.dataset.panel !== tab;
  }
  for (const button of $$('.tab')) button.addEventListener('click', () => show(button.dataset.tab));
  for (const link of $$('[data-goto]')) link.addEventListener('click', () => show(link.dataset.goto));

  // —— 功能勾选（按「玩法」「直播机器人」分组）——
  function featureBoxes(container, name, checked, tag) {
    const groups = [...new Set(state.features.map(f => f.group))];
    container.innerHTML = groups.map(group => `<fieldset><legend>${esc(group)}</legend>${state.features.filter(f => f.group === group).map(f =>
      `<label class="feature" title="${esc(f.hint || '')}"><input type="checkbox" name="${name}" value="${esc(f.id)}" ${checked.includes(f.id) ? 'checked' : ''}><span>${esc(f.name)}</span>${tag(f.id)}</label>`).join('')}</fieldset>`).join('');
  }
  const paidNow = () => online ? online.paid : paidDraft;
  function renderIssueFeatures(checked = []) {
    featureBoxes($('#feature-list'), 'feature', checked, id => paidNow().includes(id) ? '<em>收费</em>' : '');
    syncAll();
  }
  const pickedFeatures = () => $('#all-features').checked ? ['*'] : $$('#feature-list input:checked').map(i => i.value);
  function syncAll() { const all = $('#all-features').checked; for (const input of $$('#feature-list input')) input.disabled = all; $('#feature-list').classList.toggle('disabled', all); }
  $('#all-features').addEventListener('change', syncAll);
  $('#paid-only').addEventListener('click', () => { $('#all-features').checked = false; for (const input of $$('#feature-list input')) input.checked = paidNow().includes(input.value); syncAll(); });
  $('#clear-features').addEventListener('click', () => { $('#all-features').checked = false; for (const input of $$('#feature-list input')) input.checked = false; syncAll(); });

  // —— 期限 ——
  const addMonths = months => { const d = new Date(`${state.today}T12:00:00+08:00`); d.setMonth(d.getMonth() + months); return d.toISOString().slice(0, 10); };
  for (const chip of $$('[data-months]')) chip.addEventListener('click', () => { $('#issue-form').elements.term.value = 'date'; $('#expires').value = addMonths(Number(chip.dataset.months)); syncTerm(); });
  function syncTerm() { $('#expires').disabled = $('#issue-form').elements.term.value === 'forever'; }
  for (const radio of $$('[name=term]')) radio.addEventListener('change', syncTerm);

  // —— 签发 ——
  $('#issue-form').addEventListener('submit', guard(async event => {
    event.preventDefault();
    const form = event.target.elements, features = pickedFeatures();
    if (!features.length) throw new Error('至少勾一个功能');
    const forever = form.term.value === 'forever';
    if (!forever && !form.expires.value) throw new Error('请选到期日，或者选「永久」');
    const record = await api.issue({ customer: form.customer.value, machine: form.machine.value, features, expires: forever ? null : form.expires.value, note: form.note.value, replaces: form.replaces.value || undefined });
    $('#issued').hidden = false; $('#issued-code').value = record.code;
    $('#issued-summary').textContent = `${record.customer} · ${record.machine} · ${record.expires ? `到 ${record.expires}` : '永久'}`;
    form.replaces.value = ''; $('#replaces-note').textContent = '';
    await api.copy(record.code); toast('激活码已生成并复制');
    await reload(); $('#issued').scrollIntoView({ behavior: 'smooth' });
  }));
  $('#issued-copy').addEventListener('click', guard(async () => { await api.copy($('#issued-code').value); toast('已复制'); }));

  // —— 客户列表 ——
  function status(record) {
    if (record.revoked) return ['已停用', 'bad'];
    if (record.expires && record.expires < state.today) return ['已到期', 'bad'];
    if (record.expires) { const days = Math.round((Date.parse(record.expires) - Date.parse(state.today)) / 864e5); return [days <= 7 ? `还剩 ${days} 天` : '有效', days <= 7 ? 'warn' : 'ok']; }
    return ['有效', 'ok'];
  }
  const featureText = list => list[0] === '*' ? '全部功能' : list.map(nameOf).join('、');
  function renderRecords() {
    const q = $('#search').value.trim().toLowerCase(), list = state.records.filter(r => !q || [r.customer, r.machine, r.note].some(t => String(t || '').toLowerCase().includes(q)));
    $('#customer-count').textContent = state.records.length || '';
    $('#records-empty').hidden = list.length > 0;
    $('#records').innerHTML = list.map(r => { const [text, tone] = status(r); return `<tr data-id="${esc(r.id)}">
      <td><b>${esc(r.customer)}</b>${r.note ? `<small>${esc(r.note)}</small>` : ''}<small>签于 ${esc(r.issued)}</small></td>
      <td><code>${esc(r.machine)}</code></td><td class="wrap">${esc(featureText(r.features))}</td><td>${r.expires ? esc(r.expires) : '永久'}</td>
      <td><span class="pill ${tone}">${text}</span></td>
      <td class="ops"><button class="link" data-op="copy">复制激活码</button><button class="link" data-op="renew">续期/改功能</button><button class="link" data-op="revoke">${r.revoked ? '恢复' : '停用'}</button></td></tr>`; }).join('');
  }
  $('#search').addEventListener('input', renderRecords);
  $('#records').addEventListener('click', guard(async event => {
    const op = event.target.dataset.op; if (!op) return;
    const record = state.records.find(r => r.id === event.target.closest('tr').dataset.id);
    if (op === 'copy') { await api.copy(record.code); toast('激活码已复制'); }
    if (op === 'renew') {
      const form = $('#issue-form').elements;
      form.customer.value = record.customer; form.machine.value = record.machine; form.note.value = record.note || ''; form.replaces.value = record.id;
      $('#all-features').checked = record.features[0] === '*'; renderIssueFeatures(record.features[0] === '*' ? [] : record.features);
      form.term.value = record.expires ? 'date' : 'forever'; $('#expires').value = record.expires || addMonths(1); syncTerm();
      $('#replaces-note').textContent = `续期「${record.customer}」：生成的新激活码发给客户，粘贴后和旧的一起算，按到期晚的来`; $('#issued').hidden = true;
      show('issue');
    }
    if (op === 'revoke') {
      if (!record.revoked && !confirm(`停用「${record.customer}」的这张授权？发布到腾讯云后，客户的控制台会锁上这些功能。`)) return;
      await api.setRevoked({ id: record.id, revoked: !record.revoked }); await reload();
      toast(record.revoked ? '已恢复，记得到「收费功能」发布' : '已停用，记得到「收费功能」发布');
    }
  }));
  $('#export').addEventListener('click', guard(async () => { const file = await api.exportList(); if (file) toast('已导出：' + file); }));
  $('#import').addEventListener('click', guard(async () => { const result = await api.importList(); if (result) { await reload(); toast(`导入了 ${result.added} 条，现在一共 ${result.total} 条${result.batches ? `；兑换码 ${result.batches} 批` : ''}`); } }));

  // —— 收费功能 ——
  function renderPolicy() {
    featureBoxes($('#paid-list'), 'paid', paidDraft, () => '');
    $('#online-policy').textContent = online === undefined ? '读取失败' : online ? `线上：${new Date(online.updated).toLocaleString('zh-CN', { hour12: false })}` : '线上还没有发布过';
    $('#online-policy').className = 'pill' + (online ? ' ok' : '');
    const live = online ? online.paid : [], add = paidDraft.filter(id => !live.includes(id)), remove = live.filter(id => !paidDraft.includes(id));
    const revokedLocal = [...state.records.filter(r => r.revoked).map(r => r.id), ...(state.redeem_revoked || [])], pendingRevoke = revokedLocal.filter(id => !(online?.revoked || []).includes(id));
    const pendingRestore = state.records.filter(r => !r.revoked && r.unrevoked && (online?.revoked || []).includes(r.id)).length;
    const parts = [];
    if (add.length) parts.push(`要开始收费：${add.map(nameOf).join('、')}`);
    if (remove.length) parts.push(`改成免费：${remove.map(nameOf).join('、')}`);
    if (pendingRevoke.length) parts.push(`要停用 ${pendingRevoke.length} 张授权`);
    if (pendingRestore) parts.push(`要恢复 ${pendingRestore} 张授权`);
    $('#policy-diff').textContent = parts.length ? `还没发布的改动：${parts.join('；')}` : online ? '和线上一致' : '';
    $('#publish').disabled = !state.key.saved || !state.cos.saved;
    $('#publish').title = !state.key.saved ? '先导入授权私钥' : !state.cos.saved ? '先在「钥匙」里保存腾讯云上传密钥' : '';
  }
  $('#paid-list').addEventListener('change', guard(async () => { paidDraft = (await api.saveDraft($$('#paid-list input:checked').map(i => i.value))).paid; renderPolicy(); autoSync(); renderIssueFeatures(pickedFeatures().filter(f => f !== '*')); }));
  // 功能列表从腾讯云读（新功能不用重装授权助手），和收费清单一起刷新。
  const setSource = text => { for (const el of $$('.features-source')) el.textContent = text; };
  function renderFeaturesSource() {
    const info = state.features_info || {}, when = info.updated ? new Date(info.updated).toLocaleDateString('zh-CN') : '';
    if (info.source !== 'online' && !info.error) { setSource('功能列表：正在读线上最新的…'); return; }
    setSource(info.source === 'online' ? `功能列表：线上最新（控制台 v${info.version}，${when} 更新），共 ${state.features.length} 个`
      : info.source === 'cache' ? `功能列表：没读到线上的（${info.error}），先用上次读到的（控制台 v${info.version}）`
      : `功能列表：没读到线上的${info.error ? `（${info.error}）` : ''}，先用自带的`);
  }
  // 读线上最新的列表，返回比原来多出来的功能名字和有没有变化。
  async function loadFeatures() {
    const before = state.features, result = await api.refreshFeatures();
    state.features = result.features; state.features_info = result.features_info;
    renderFeaturesSource();
    return { added: result.features.filter(f => !before.some(b => b.id === f.id)).map(f => f.name), changed: JSON.stringify(before) !== JSON.stringify(result.features) };
  }
  async function loadOnline() {
    try { online = await api.onlinePolicy(); } catch (error) { online = undefined; toast(message(error), true); }
    if (!state.draft && online) paidDraft = online.paid;
  }
  // 重画几处功能勾选，已经勾上的保留。
  function redrawFeatures() {
    const ticked = list => $$(`${list} input:checked`).map(i => i.value);
    renderIssueFeatures(ticked('#feature-list'));
    if (redeemOn) { renderBatchFeatures(ticked('#batch-features')); renderRedeem(); }
    renderPolicy(); renderRecords();
  }
  // 点「同步功能列表」（loud）：功能列表和收费清单都重读。自动的那种：列表没变就不动界面。
  let featuresBusy = null, lastFeatures = 0;
  async function syncFeatures(loud = false) {
    if (featuresBusy) { if (!loud) return; await featuresBusy.catch(() => {}); }
    const work = (async () => {
      lastFeatures = Date.now();
      const { added, changed } = await loadFeatures(), error = state.features_info?.error;
      if (loud || changed) { await loadOnline(); redrawFeatures(); }
      if (error) { if (loud) toast(`没同步上：${error}`, true); }
      else if (added.length) toast(`功能列表已更新，新增：${added.join('、')}`);
      else if (loud && online !== undefined) toast(changed ? '功能列表已更新' : `已经是最新的，共 ${state.features.length} 个功能`);
    })();
    featuresBusy = work;
    try { await work; } finally { if (featuresBusy === work) featuresBusy = null; }
  }
  for (const button of $$('.sync-features')) button.addEventListener('click', guard(async () => {
    for (const b of $$('.sync-features')) { b.disabled = true; b.textContent = '同步中…'; }
    try { await syncFeatures(true); }
    finally { for (const b of $$('.sync-features')) { b.disabled = false; b.textContent = '同步功能列表'; } }
  }));
  // 一直开着也能拿到新功能：切回来时（隔 30 秒以上）读一次，开着不动每 5 分钟读一次。
  const autoFeatures = gap => { if (booted && !document.hidden && Date.now() - lastFeatures > gap) syncFeatures().catch(() => {}); };
  document.addEventListener('visibilitychange', () => autoFeatures(30000));
  window.addEventListener('focus', () => autoFeatures(30000));
  setInterval(() => autoFeatures(290000), 60000);
  $('#publish').addEventListener('click', guard(async () => {
    const paid = $$('#paid-list input:checked').map(i => i.value);
    if (!confirm(paid.length ? `发布后这些功能要授权才能用：\n${paid.map(nameOf).join('、')}\n\n确定发布？` : '发布后所有功能都免费，确定？')) return;
    $('#publish').disabled = true; $('#publish').textContent = '发布中…';
    try { online = await api.publish(paid); paidDraft = online.paid; toast('已发布，客户的控制台 6 小时内生效'); autoSync(); }
    finally { $('#publish').textContent = '发布到腾讯云'; renderPolicy(); }
  }));

  // —— 兑换码 ——
  const redeemOn = !!api.makeBatch;
  if (!redeemOn) $('#redeem-tab').hidden = true;
  const termText = b => b.days ? `兑换后 ${b.days} 天` : b.expires ? `到 ${b.expires}` : '永久';
  function renderBatchFeatures(checked = []) { featureBoxes($('#batch-features'), 'bfeature', checked, id => paidNow().includes(id) ? '<em>收费</em>' : ''); syncBatchAll(); }
  function syncBatchAll() { const all = $('#batch-all').checked; for (const input of $$('#batch-features input')) input.disabled = all; $('#batch-features').classList.toggle('disabled', all); }
  $('#batch-all').addEventListener('change', syncBatchAll);
  $('#batch-paid-only').addEventListener('click', () => { $('#batch-all').checked = false; for (const input of $$('#batch-features input')) input.checked = paidNow().includes(input.value); syncBatchAll(); });
  for (const chip of $$('[data-days]')) chip.addEventListener('click', () => { $('#batch-form').elements.bterm.value = 'days'; $('#batch-days').value = chip.dataset.days; syncBatchTerm(); });
  function syncBatchTerm() { const term = $('#batch-form').elements.bterm.value; $('#batch-days').disabled = term !== 'days'; $('#batch-expires').disabled = term !== 'date'; }
  for (const radio of $$('[name=bterm]')) radio.addEventListener('change', syncBatchTerm);
  function renderRedeem() {
    if (!redeemOn) return;
    const list = state.batches || [];
    $('#batch-count').textContent = list.length || '';
    if (document.activeElement !== $('#redeem-url')) $('#redeem-url').value = state.redeem_url || '';
    $('#redeem-pill').textContent = state.redeem_url ? '已设置' : '未设置'; $('#redeem-pill').className = 'pill' + (state.redeem_url ? ' ok' : '');
    $('#batch-button').disabled = !state.cos.saved; $('#batch-button').title = state.cos.saved ? '' : '先在「钥匙」里保存腾讯云上传密钥';
    $('#batches-empty').hidden = list.length > 0;
    $('#batches').innerHTML = list.map(b => `<tr data-id="${esc(b.id)}">
      <td><code>${esc(b.id)}</code>${b.customer ? `<small>显示为「${esc(b.customer)}」</small>` : ''}${b.note ? `<small>${esc(b.note)}</small>` : ''}<small>${new Date(b.created).toLocaleDateString('zh-CN')}</small></td>
      <td class="wrap">${esc(featureText(b.features))}</td><td>${esc(termText(b))}</td><td>${b.codes.length}</td>
      <td><span class="pill ${b.disabled ? 'bad' : 'ok'}">${b.disabled ? '已停用' : '可兑换'}</span></td>
      <td class="ops"><button class="link" data-bop="copy">复制全部</button><button class="link" data-bop="export">导出</button><button class="link" data-bop="disable">${b.disabled ? '恢复' : '停用'}</button></td></tr>`).join('');
  }
  $('#redeem-url-save').addEventListener('click', guard(async () => { const config = await api.saveRedeemUrl($('#redeem-url').value); await reload(); toast(`已保存：${config.url}`); }));
  $('#batch-form').addEventListener('submit', guard(async event => {
    event.preventDefault();
    const form = event.target.elements, features = $('#batch-all').checked ? ['*'] : $$('#batch-features input:checked').map(i => i.value);
    if (!features.length) throw new Error('至少勾一个功能');
    const term = form.bterm.value;
    if (term === 'date' && !form.bexpires.value) throw new Error('请选到期日');
    const input = { features, count: Number(form.count.value), customer: form.customer.value, note: form.note.value, days: term === 'days' ? Number(form.days.value) : null, expires: term === 'date' ? form.bexpires.value : null };
    if (!confirm(`生成 ${input.count} 个兑换码：${featureText(features)}，${termText(input)}。\n生成后马上传到腾讯云，谁拿到码都能兑换。确定？`)) return;
    $('#batch-button').disabled = true; $('#batch-button').textContent = '生成中…';
    try {
      const record = await api.makeBatch(input);
      $('#batch-made').hidden = false; $('#batch-made').dataset.id = record.id; $('#batch-codes').value = record.codes.join('\n');
      $('#batch-summary').textContent = `批次 ${record.id} · ${record.codes.length} 个 · ${featureText(record.features)} · ${termText(record)}`;
      await reload(); toast('已生成并上传'); $('#batch-made').scrollIntoView({ behavior: 'smooth' });
    } finally { $('#batch-button').textContent = '生成并上传'; renderRedeem(); }
  }));
  $('#batch-made-copy').addEventListener('click', guard(async () => { await api.copy($('#batch-codes').value); toast('已复制全部兑换码'); }));
  $('#batch-made-export').addEventListener('click', guard(async () => { const file = await api.batchExport($('#batch-made').dataset.id); if (file) toast('已导出：' + file); }));
  $('#batches').addEventListener('click', guard(async event => {
    const op = event.target.dataset.bop; if (!op) return;
    const batch = state.batches.find(b => b.id === event.target.closest('tr').dataset.id);
    if (op === 'copy') { await api.copy(batch.codes.join('\n')); toast(`已复制 ${batch.codes.length} 个兑换码`); }
    if (op === 'export') { const file = await api.batchExport(batch.id); if (file) toast('已导出：' + file); }
    if (op === 'disable') {
      if (!batch.disabled && !confirm(`停用批次 ${batch.id}？停用后这批里还没兑换的码都兑换不了（已经激活的客户不受影响，要停他们的授权得在收费清单里停用）。`)) return;
      await api.batchDisable({ id: batch.id, disabled: !batch.disabled }); await reload(); toast(batch.disabled ? '已恢复' : '已停用');
    }
  }));
  async function check() {
    const info = await api.checkCode($('#check-code').value), box = $('#check-result');
    state.lastCheck = info;
    const used = info.used ? `已兑换：机器码 <code>${esc(info.used.machine)}</code>，${esc(info.used.issued)} 兑换${info.used.expires ? `，到 ${esc(info.used.expires)}` : '，永久'}` : '还没兑换';
    box.innerHTML = `<div><b>${esc(info.code)}</b> · 批次 ${esc(info.batch)}${info.disabled ? ' · <b>批次已停用</b>' : ''}</div><div>${esc(featureText(info.features))} · ${esc(termText(info))}</div><div>${used}</div>${info.used ? '<div class="actions"><button class="button ghost" id="reset-button" type="button">解绑（客户换电脑）</button></div>' : ''}`;
    box.hidden = false;
  }
  $('#check-button').addEventListener('click', guard(check));
  $('#check-code').addEventListener('keydown', event => { if (event.key === 'Enter') $('#check-button').click(); });
  $('#check-result').addEventListener('click', guard(async event => {
    if (event.target.id !== 'reset-button') return;
    if (!confirm('解绑后，客户可以用这个兑换码在新电脑上再兑换一次。确定解绑？')) return;
    const old = state.lastCheck?.used?.license;
    const revoke = old && confirm('旧电脑上的激活码要不要一起停用？\n选「确定」：记进停用名单，下次在「收费功能」点「发布到腾讯云」后旧电脑锁上。\n选「取消」：旧电脑继续能用。') ? old : null;
    await api.batchReset({ code: $('#check-code').value, revoke });
    await reload(); await check(); toast(revoke ? '已解绑，旧激活码等你发布收费清单后停用' : '已解绑');
  }));

  // —— 钥匙 ——
  function renderSetup() {
    const k = state.key;
    $('#key-pill').textContent = k.saved ? '已导入' : '未导入'; $('#key-pill').className = 'pill' + (k.saved ? ' ok' : '');
    $('#key-info').textContent = k.saved ? `指纹 ${k.fingerprint}${k.match ? '（和控制台对得上）' : '（和控制台对不上！）'}` : k.error || `应该导入指纹为 ${state.expected} 的私钥`;
    $('#key-clear').hidden = !k.saved; $('#key-import').textContent = k.saved ? '重新导入' : '导入私钥文件';
    $('#need-key').hidden = k.saved; $('#issue-button').disabled = !k.saved;
    $('#setup-dot').hidden = k.saved && state.cos.saved;
    $('#cos-pill').textContent = state.cos.saved ? '已保存' : '未设置'; $('#cos-pill').className = 'pill' + (state.cos.saved ? ' ok' : '');
    $('#cos-saved').hidden = !state.cos.saved; $('#cos-form').hidden = state.cos.saved; $('#cos-id').textContent = state.cos.id || '';
    $('#version').textContent = `小萝卜授权助手 v${state.version}${state.encryption ? '' : ' · 这台电脑的系统加密不可用，钥匙存不了'}`;
  }
  $('#key-import').addEventListener('click', guard(async () => { if (await api.importKey()) { await reload(); toast('私钥已导入'); } }));
  $('#key-clear').addEventListener('click', guard(async () => { if (!confirm('从这台电脑删掉私钥？（原文件不受影响，之后可以再导入）')) return; await api.clearKey(); await reload(); }));
  $('#cos-form').addEventListener('submit', guard(async event => { event.preventDefault(); const f = event.target.elements; await api.saveCredentials({ secretId: f.secretId.value, secretKey: f.secretKey.value }); f.secretKey.value = ''; await reload(); toast('上传密钥已保存'); }));
  $('#cos-change').addEventListener('click', guard(async () => { await api.clearCredentials(); await reload(); }));

  // —— 电脑版 ⇄ 手机版同步：打开时、改了东西后、切回来时（隔 30 秒以上）自动同步一次 ——
  const timeText = at => new Date(at).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  let syncBusy = false, syncAgain = false, syncTimer = 0, lastSync = 0, booted = false;
  function renderSync() {
    const s = state.sync || {}, pill = $('#sync-pill');
    pill.textContent = !s.ready ? '未开启' : syncBusy ? '同步中…' : s.error ? '同步失败' : s.at ? '已同步' : '还没同步过';
    pill.className = 'pill' + (s.ready && !s.error && s.at ? ' ok' : s.ready && s.error ? ' bad' : '');
    $('#sync-info').textContent = !s.ready ? '先导入授权私钥、保存腾讯云上传密钥。' : s.error ? `没同步上：${s.error}${s.at ? `（上次成功 ${timeText(s.at)}）` : ''}` : s.at ? `上次同步 ${timeText(s.at)}` : '';
    $('#sync-now').disabled = !s.ready || syncBusy;
  }
  async function runSync(loud = false) {
    if (!api.sync || !state?.sync?.ready) return;
    if (syncBusy) { syncAgain = true; return; }
    syncBusy = true; renderSync();
    try {
      const result = await api.sync(); lastSync = Date.now();
      if (loud) toast(result.pulled ? `已同步：客户 ${result.records} 个、兑换码 ${result.batches} 批` : '已同步，两边一样');
    } catch (error) { if (loud) toast(message(error), true); }
    finally { syncBusy = false; await reload(false); if (syncAgain) { syncAgain = false; autoSync(); } }
  }
  function autoSync() { clearTimeout(syncTimer); syncTimer = setTimeout(() => runSync(), 800); }
  $('#sync-now').addEventListener('click', () => runSync(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && booted && Date.now() - lastSync > 30000) autoSync(); });

  async function reload(sync = true) {
    state = await api.state();
    if (state.draft) paidDraft = state.draft.paid;
    renderSetup(); renderRecords(); renderPolicy(); renderFeaturesSource(); renderRedeem(); renderSync();
    if (sync && booted) autoSync();
  }
  guard(async () => {
    await reload();
    renderIssueFeatures([]); $('#expires').value = addMonths(1); syncTerm();
    if (redeemOn) { renderBatchFeatures([]); $('#batch-expires').value = addMonths(1); syncBatchTerm(); }
    if (!state.key.saved) show('setup');
    await loadFeatures().catch(() => {}); lastFeatures = Date.now();
    await loadOnline(); redrawFeatures();
    booted = true; runSync();
  })();
})();
