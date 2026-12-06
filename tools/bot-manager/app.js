// 小萝卜机器人多开 · 管理窗口：一个账号一行，看状态、启动停止、打开设置。
(() => {
  const $ = s => document.querySelector(s), api = window.manager;
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const message = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  function toast(text, error = false) { const el = $('#toast'); el.textContent = text; el.className = 'toast' + (error ? ' error' : ''); el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, error ? 5000 : 2400); }
  const guard = work => async (...args) => { try { await work(...args); } catch (error) { toast(message(error), true); } };
  const STATUS = { running: '运行中', starting: '启动中…', stopping: '停止中…', stopped: '已停止', error: '出错了' };
  const LIVE = { connected: '已连接', connecting: '连接中', reconnecting: '重连中', authorizing: '等待授权', error: '连接失败', disconnected: '未连接' };
  let state = null;

  function facts(a) {
    if (a.status === 'error') return `<span class="warn">${esc(a.error)}</span>`;
    if (a.status !== 'running') return '<span>没在运行</span>';
    const i = a.info;
    if (!i) return '<span>正在读取…</span>';
    return [
      i.account ? `<span>B站账号 <b>${esc(i.account)}</b></span>` : '<span class="warn">还没扫码登录</span>',
      i.room ? `<span>直播间 <b>${esc(i.room)}</b> · ${LIVE[i.live] || i.live}</span>` : '<span class="warn">还没填直播间</span>',
      `<span>机器人 <b>${i.robot ? '开着' : '关着'}</b>${i.extra ? ` · 另有 ${i.extra} 个直播间` : ''}</span>`,
    ].join('');
  }
  function render() {
    const list = state.accounts;
    $('#empty').hidden = list.length > 0;
    const running = list.filter(a => a.status === 'running').length;
    $('#summary').textContent = list.length ? `${list.length} 个账号，${running} 个在运行` : 'B站直播机器人 · 一个账号一行';
    $('#autostart').checked = !!state.settings.autostart;
    const gb = n => (n / 1024 ** 3).toFixed(1);
    $('#memory').textContent = `这台电脑内存：剩 ${gb(state.memory.free)} GB / 共 ${gb(state.memory.total)} GB（每个账号大约用 0.1～0.2 GB）  ·  v${state.version}`;
    // 菜单开着时不重画，免得点到一半菜单没了。
    if (document.querySelector('.more[open]')) return;
    $('#list').innerHTML = list.map(a => {
      const on = a.status === 'running' || a.status === 'starting';
      return `<div class="row" data-id="${esc(a.id)}">
        <div class="who"><b>${esc(a.name)}</b><small>${esc(a.id)} · 端口 ${a.port}</small><div class="status ${a.status}"><i></i>${STATUS[a.status] || a.status}</div></div>
        <div class="facts">${facts(a)}</div>
        <div class="ops">
          <button class="button" data-op="open" ${a.status === 'running' ? '' : 'disabled'}>${a.open ? '切到设置窗口' : '打开设置'}</button>
          <button class="button ghost" data-op="${on ? 'stop' : 'start'}" ${a.status === 'stopping' ? 'disabled' : ''}>${on ? '停止' : '启动'}</button>
          <details class="more"><summary>⋯</summary><div class="menu">
            <button data-op="rename">改备注名</button>
            <button data-op="restart">重启</button>
            <button data-op="logs">打开数据文件夹</button>
            <button data-op="remove" class="danger">删除账号</button>
          </div></details>
        </div></div>`;
    }).join('');
  }
  api.onState(next => { state = next; render(); });

  // 改名 / 添加用同一个小对话框。
  function askName(title, value = '') {
    return new Promise(resolve => {
      const dialog = $('#name-dialog');
      $('#name-title').textContent = title; $('#name-input').value = value;
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? $('#name-input').value : null), { once: true });
      dialog.showModal(); $('#name-input').select();
    });
  }
  $('#name-input').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); $('#name-dialog').close('ok'); } });

  $('#add').addEventListener('click', guard(async () => {
    const name = await askName('添加账号');
    if (name === null) return;
    await api.add(name);
    toast('已添加并启动，点「打开设置」扫码登录');
  }));
  $('#start-all').addEventListener('click', guard(() => api.startAll()));
  $('#stop-all').addEventListener('click', guard(async () => { if (confirm('停掉所有账号的机器人？')) await api.stopAll(); }));
  $('#autostart').addEventListener('change', guard(event => api.autostart(event.target.checked)));
  document.addEventListener('click', event => { for (const open of document.querySelectorAll('.more[open]')) if (!open.contains(event.target)) open.open = false; });

  $('#list').addEventListener('click', guard(async event => {
    const button = event.target.closest('[data-op]'); if (!button) return;
    const id = button.closest('.row').dataset.id, account = state.accounts.find(a => a.id === id), op = button.dataset.op;
    button.closest('.more')?.removeAttribute('open');
    if (op === 'open') await api.open(id);
    if (op === 'start') await api.start(id);
    if (op === 'stop') await api.stop(id);
    if (op === 'restart') { await api.restart(id); toast('已重启'); }
    if (op === 'logs') await api.logs(id);
    if (op === 'rename') { const name = await askName('改备注名', account.name); if (name !== null) await api.rename(id, name); }
    if (op === 'remove') {
      if (!confirm(`删除「${account.name}」？\n\n会停掉它的机器人，登录信息和设置一起删掉（数据文件夹放进回收站，误删还能找回来）。`)) return;
      await api.remove(id); toast('已删除');
    }
    render();
  }));

  api.state().then(next => { state = next; render(); });
})();
