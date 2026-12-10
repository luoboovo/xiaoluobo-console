// 游戏页右侧设置栏分页签：礼物、玩法设置、画面这些分开放，不用在一长条里找。
// 只是把右侧栏的卡片分组显示/隐藏，不挪动元素，各游戏脚本照常按 id 找元素。
// 没写进分组的卡片归到第一个页签，什么都不会丢；新加进来的卡片也一样。
const SPECS = {
  'noodle-view': { aside: '.noodle-builder', follow: ['#builder-fields'], tabs: [
    ['礼物效果', '.gift-settings'],
    ['玩法设置', '#raid-duration-form, #thief-range-form, #cafe-recipe, #cook-duration-form'],
    ['场景', '.builder-heading, .module-list, #builder-fields, .layer-order'],
    ['顾客', '#customer-queue-form']] },
  'feeding-view': { aside: '.feeding-options', tabs: [
    ['礼物规则', '#feeding-gift-settings'], ['弹幕互动', '#feeding-chat-settings'], ['显示', '#feeding-settings'], ['备份', 'div.feeding-card']] },
  'overtime-view': { aside: 'aside.overtime-card', tabs: [
    ['礼物规则', '#overtime-gift-settings'], ['时间', '#overtime-settings, .manual-row'], ['外观', '#overtime-look'], ['合体', '#overtime-combo']] },
  'danmaku-view': { aside: '.danmaku-sidebar', tabs: [
    ['画面', 'article:nth-of-type(1)'], ['背景', 'article:nth-of-type(2)'], ['气泡', 'article:nth-of-type(3), article:nth-of-type(4)']] },
  'gift-wall-view': { aside: '.gift-wall-sidebar', tabs: [
    ['记录', 'article:nth-of-type(1), article:nth-of-type(4)'], ['特效', 'article:nth-of-type(2), article:nth-of-type(5)'], ['长截图', 'article:nth-of-type(3)']] },
  'bomb-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants'], ['玩法设置', 'article:nth-of-type(1), .bomb-restart-card, .idle-kick-card'], ['画面', '.bomb-scene-card']] },
  'roulette-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants, article:nth-of-type(4)'], ['玩法设置', 'article:nth-of-type(1), .roulette-sound, .idle-kick-card']] },
  'dice-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants, #dice-guesses-card, article:nth-of-type(5)'], ['玩法设置', 'article:nth-of-type(1), .roulette-sound, .idle-kick-card']] },
  'fuweng-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants, .fuweng-link-card'], ['玩法设置', '.fuweng-settings-card'], ['奖惩列表', '.fuweng-lists-card']] },
  'blackjack-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants, article:nth-of-type(4)'], ['玩法设置', 'article:nth-of-type(1), .roulette-sound, .idle-kick-card']] },
  'draw-view': { aside: '.bomb-sidebar', tabs: [
    ['玩家', '.bomb-participants'], ['玩法设置', '.draw-link-card, article:nth-of-type(3), .idle-kick-card']] }
};
const store = { get: key => { try { return localStorage.getItem(key); } catch { return null; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch {} } };
for (const [viewId, spec] of Object.entries(SPECS)) {
  const aside = document.querySelector(`#${viewId} ${spec.aside}`);
  if (!aside || aside.querySelector(':scope > .sidebar-tabs')) continue;
  const owner = new Map();
  spec.tabs.forEach(([, selector], index) => {
    for (const part of selector.split(',')) for (const el of aside.querySelectorAll(`:scope > ${part.trim()}`)) if (!owner.has(el)) owner.set(el, index);
  });
  const key = `sidebar-tab:${viewId}`;
  let active = Number(store.get(key)) || 0; if (active >= spec.tabs.length) active = 0;
  const bar = document.createElement('div');
  bar.className = 'sidebar-tabs'; bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', '设置分类');
  const buttons = spec.tabs.map(([label], index) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'sidebar-tab'; button.setAttribute('role', 'tab'); button.textContent = label;
    button.addEventListener('click', () => select(index, true));
    return button;
  });
  bar.append(...buttons);
  bar.addEventListener('keydown', event => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0; if (!step) return;
    event.preventDefault(); select((active + step + buttons.length) % buttons.length, true); buttons[active].focus();
  });
  function apply() {
    for (const el of aside.children) if (el !== bar) el.toggleAttribute('data-tab-off', (owner.has(el) ? owner.get(el) : 0) !== active);
  }
  function select(index, remember) {
    active = index; if (remember) store.set(key, String(index));
    buttons.forEach((button, i) => { button.classList.toggle('active', i === index); button.setAttribute('aria-selected', String(i === index)); button.tabIndex = i === index ? 0 : -1; });
    apply();
  }
  aside.prepend(bar); aside.classList.add('has-sidebar-tabs');
  select(active, false);
  // 后加进来的卡片也按规则显示；「跟随」的元素（比如面馆的搭建面板）一出现就切到它所在的页签。
  new MutationObserver(apply).observe(aside, { childList: true });
  for (const selector of spec.follow || []) {
    const target = aside.querySelector(`:scope > ${selector}`); if (!target) continue;
    new MutationObserver(() => { if (!target.hidden && owner.get(target) !== active) select(owner.get(target), false); }).observe(target, { attributes: true, attributeFilter: ['hidden'] });
  }
}
