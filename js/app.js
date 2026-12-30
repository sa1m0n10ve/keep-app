const $ = (id) => document.getElementById(id);
const REMAIN_CHOICES = ['◎', '〇', '△', '×'];
let state = null; // サーバーから届いた最新の一覧
const toastBox = $('toast'); // 詳細画面の中へ移したり外したりするので、最初に覚えておく

// 文字は必ず textContent で入れる(名前やメモに記号があっても安全にするため)
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  });
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// ---------- 小道具 ----------
// ひらがな/カタカナ、全角/半角、スペースの違いを無視して探せるようにする
function normalize(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// ---------- 検索と並び替え ----------
const collator = new Intl.Collator('ja', { numeric: true });
const SORTS = {
  no: { label: '番号', compare: (a, b) => collator.compare(a.no, b.no) },
  // 名前は読み仮名のあいうえお順。読み仮名がなければお客様名で並べる
  name: { label: '名前', compare: (a, b) => collator.compare(normalize(a.kana || a.name), normalize(b.kana || b.name)) },
  date: { label: '流した日', compare: (a, b) => collator.compare(a.date, b.date) },
};
const sorting = {
  sort: { key: 'no', desc: false },
  flowedSort: { key: 'date', desc: true },
};

// 番号が一致したもの、名前の先頭が一致したもの、途中が一致したものの順。その中は選んだ並び順
function search(list, query, { key, desc }) {
  const q = normalize(query);
  const rank = (k) => {
    if (!q || k.no === q) return 0;
    const texts = [normalize(k.name), normalize(k.kana)];
    if (texts.some((t) => t.startsWith(q))) return 1;
    return texts.some((t) => t.includes(q)) ? 2 : -1;
  };
  const compare = SORTS[key].compare;
  return list
    .map((k) => ({ k, r: rank(k) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || (desc ? -1 : 1) * compare(a.k, b.k) || a.k.row - b.k.row)
    .map((x) => x.k);
}

// 選んでいるボタンをもう一度押すと、昇順と降順が入れ替わる
function renderSort(id, keys) {
  const now = sorting[id];
  $(id).replaceChildren(...keys.map((key) => {
    const on = now.key === key;
    return el('button', {
      type: 'button', 'aria-pressed': String(on),
      'aria-label': SORTS[key].label + (on ? (now.desc ? '(降順)' : '(昇順)') : '') + 'で並び替え',
      onclick: () => {
        sorting[id] = { key, desc: on ? !now.desc : key === 'date' };
        render();
      },
    }, SORTS[key].label + (on ? (now.desc ? ' ↓' : ' ↑') : ''));
  }));
}

const toTime = (text) => {
  const [y, m, d] = text.split('/').map(Number);
  return Date.UTC(y, m - 1, d);
};
const daysLeft = (keep) => (keep.due ? Math.round((toTime(keep.due) - toTime(state.today)) / 86400000) : null);

function dueInfo(keep) {
  const days = daysLeft(keep);
  if (days === null) return { cls: 'none', text: '期限なし' };
  if (days < 0) return { cls: 'over', text: `${-days}日すぎ` };
  if (days === 0) return { cls: 'soon', text: '今日まで' };
  return { cls: days <= CONFIG.SOON_DAYS ? 'soon' : 'ok', text: `あと${days}日` };
}

// 「R8/03/28 05/19」→ 新しい順の日付の一覧
function visitDates(text) {
  let year = '';
  const dates = [];
  text.split(/[\s,、]+/).forEach((token) => {
    const m = token.match(/^(?:R(\d{1,2})\/)?(\d{1,2})\/(\d{1,2})$/);
    if (!m) return;
    if (m[1]) year = String(Number(m[1]) + 2018) + '/';
    dates.push(year + m[2].padStart(2, '0') + '/' + m[3].padStart(2, '0'));
  });
  return dates.reverse();
}

// ---------- 通信 ----------
// 保存には数秒かかるので、待たずに閉じて次のお客様を探せるようにする。
// 続けて押された操作は、押した順に1つずつ送る
let queue = Promise.resolve();
let waiting = 0;
let view = 0; // 詳細画面を開く・閉じるたびに増える番号

function enqueue(job) {
  waiting++;
  document.body.classList.add('busy');
  const result = queue.then(job);
  queue = result.catch(() => {}).then(() => {
    waiting--;
    document.body.classList.toggle('busy', waiting > 0);
  });
  return result;
}

// 成功し、まだ同じ画面を開いているときだけ true を返す(閉じたあとに画面が勝手に開かないようにするため)
async function run(action, payload, message, canUndo = true) {
  const startView = view;
  const locked = [...$('sheet').querySelectorAll('button:not(.close), input, textarea, select')].filter((b) => !b.disabled);
  locked.forEach((b) => (b.disabled = true));
  const staff = $('staff').value;
  const who = payload.target && payload.target.name ? payload.target.name + '：' : '';
  toast(who + '保存しています…', { sticky: true });
  try {
    state = await enqueue(() => Api.call(action, { ...payload, staff }));
    render();
    const latest = state.history[0];
    toast(who + message, canUndo && latest ? { undoId: latest.id } : {});
    return view === startView;
  } catch (e) {
    toast(who + e.message, { error: true });
    return false;
  } finally {
    locked.forEach((b) => (b.disabled = false));
  }
}

async function refresh(quiet) {
  if (waiting) return;
  if (!quiet) toast('読み込んでいます…', { sticky: true });
  try {
    state = await enqueue(() => Api.call('load'));
    render();
    if (!quiet) toast('最新の情報です');
  } catch (e) {
    toast(e.message, { error: true });
  }
}

let toastTimer;
function toast(message, { undoId, error, sticky } = {}) {
  clearTimeout(toastTimer);
  const box = toastBox;
  box.replaceChildren(el('span', {}, message));
  if (undoId) box.append(el('button', { type: 'button', onclick: () => undo(undoId) }, '元に戻す'));
  box.classList.toggle('is-error', !!error);
  // 詳細画面(dialog)が開いているときは、その中に入れないと後ろに隠れる
  ($('sheet').open ? $('sheet') : document.body).append(box);
  box.hidden = false;
  if (!sticky) toastTimer = setTimeout(() => (box.hidden = true), undoId ? 10000 : 5000);
}

async function undo(id) {
  if (await run('undo', { id }, '元に戻しました', false)) closeSheet();
}

// ---------- 一覧 ----------
function keepCard(keep) {
  const due = dueInfo(keep);
  return el('button', { type: 'button', className: 'keep', onclick: () => openKeep(keep) },
    el('span', { className: 'no' }, keep.no),
    el('span', { className: 'who' },
      el('strong', {}, keep.name || '(名前なし)'),
      el('small', {}, keep.kana),
      keep.brands.length > 0 && el('span', { className: 'brands' }, ...keep.brands.map((b) => el('i', {}, b)))),
    el('span', { className: 'state' },
      el('b', { title: '残量' }, keep.remain || '–'),
      el('span', { className: 'due ' + due.cls }, due.text)));
}

const NOT_FOUND = '見つかりません。漢字の一部や、ひらがなでも試してください。';

function render() {
  renderSort('sort', ['no', 'name']);
  const list = search(state.keeps, $('query').value, sorting.sort);
  $('count').textContent = $('query').value ? `${list.length}件` : `全${list.length}件`;
  $('results').replaceChildren(...list.map(keepCard));
  if (!list.length) {
    $('results').append(el('div', { className: 'empty' }, el('p', {}, NOT_FOUND),
      el('button', { type: 'button', className: 'primary', onclick: openCreate }, `「${$('query').value.trim()}」を新規追加`)));
  }
  renderDue();
  renderFlowed();
  renderHistory();
  renderStaff();
}

function renderDue() {
  const dated = state.keeps.filter((k) => k.due).sort((a, b) => daysLeft(a) - daysLeft(b));
  const over = dated.filter((k) => daysLeft(k) < 0);
  const soon = dated.filter((k) => daysLeft(k) >= 0 && daysLeft(k) <= CONFIG.SOON_DAYS);
  const none = state.keeps.filter((k) => !k.due);
  $('dueBadge').textContent = over.length;
  $('dueBadge').hidden = !over.length;
  const block = (title, list, note) =>
    [el('h2', {}, `${title} ${list.length}件`), note && el('p', { className: 'muted' }, note),
      el('div', { className: 'list' }, ...list.map(keepCard))].filter(Boolean);
  $('tab-due').replaceChildren(
    ...block('期限切れ', over),
    ...block(`${CONFIG.SOON_DAYS}日以内`, soon),
    el('details', {}, el('summary', {}, `キープ日が未入力 ${none.length}件`), el('div', { className: 'list' }, ...none.map(keepCard))));
}

function flowedCard(item) {
  return el('button', { type: 'button', className: 'keep', onclick: () => openFlowed(item) },
    el('span', { className: 'no' }, item.no),
    el('span', { className: 'who' },
      el('strong', {}, item.name || '(名前なし)'),
      el('small', {}, item.kana),
      item.brands.length > 0 && el('span', { className: 'brands' }, ...item.brands.map((b) => el('i', {}, b)))),
    el('span', { className: 'state' }, el('small', {}, '流した日'), el('span', {}, item.date || '–')));
}

function renderFlowed() {
  renderSort('flowedSort', ['date', 'no', 'name']);
  const list = search(state.flowed || [], $('flowedQuery').value, sorting.flowedSort);
  $('flowedCount').textContent = $('flowedQuery').value ? `${list.length}件` : `全${list.length}件`;
  $('flowedResults').replaceChildren(...list.map(flowedCard));
  if (!list.length) $('flowedResults').append(el('p', { className: 'empty' }, $('flowedQuery').value ? NOT_FOUND : 'まだありません。'));
}

function renderHistory() {
  const items = state.history.map((h) =>
    el('div', { className: 'history' + (h.undone ? ' undone' : '') },
      el('div', {},
        el('strong', {}, `No.${h.no} ${h.name}`),
        el('span', {}, h.label),
        el('small', {}, h.at + (h.staff ? '・' + h.staff : ''))),
      h.undone ? el('small', {}, '取消済み') : el('button', { type: 'button', className: 'ghost', onclick: () => undo(h.id) }, '元に戻す')));
  $('tab-history').replaceChildren(el('h2', {}, '最近の操作'),
    ...(items.length ? items : [el('p', { className: 'empty' }, 'まだ操作はありません。')]));
}

// ---------- 担当者(任意) ----------
let staffTimer;
function renderStaff() {
  const select = $('staff');
  const current = select.value;
  select.hidden = !state.staff.length;
  select.replaceChildren(el('option', { value: '' }, '担当:未選択'), ...state.staff.map((n) => el('option', { value: n }, n)));
  select.value = state.staff.includes(current) ? current : '';
}
function keepStaff() {
  clearTimeout(staffTimer);
  staffTimer = setTimeout(() => ($('staff').value = ''), CONFIG.STAFF_RESET_MINUTES * 60000);
}

// ---------- 詳細・入力画面 ----------
function openSheet(title, ...content) {
  view++;
  $('sheet').replaceChildren(
    el('div', { className: 'sheet-head' },
      el('h2', { id: 'sheetTitle' }, title),
      el('button', { type: 'button', className: 'ghost close', onclick: closeSheet }, '閉じる')),
    ...content.filter(Boolean));
  if (!$('sheet').open) $('sheet').showModal();
  $('sheet').scrollTop = 0;
  if (!toastBox.hidden) $('sheet').append(toastBox);
}
function closeSheet() {
  view++;
  document.body.append(toastBox);
  if ($('sheet').open) $('sheet').close();
}

const targetOf = (keep) => ({ row: keep.row, no: keep.no, name: keep.name });

function reopen(keep, name = keep.name) {
  const same = state.keeps.filter((k) => k.no === keep.no && k.name === name);
  const next = same.find((k) => k.row === keep.row) || same[0];
  if (next) openKeep(next);
  else closeSheet();
}

function openKeep(keep) {
  const due = dueInfo(keep);
  const visits = visitDates(keep.visits);
  const visitedToday = visits[0] === state.today;
  const act = async (action, payload, message) => {
    if (await run(action, { target: targetOf(keep), ...payload }, message)) reopen(keep);
  };

  openSheet(keep.name || '(名前なし)',
    el('div', { className: 'big-no' }, el('small', {}, 'No.'), keep.no,
      el('span', { className: 'due ' + due.cls }, due.text)),
    el('dl', {},
      el('dt', {}, '銘柄'), el('dd', {}, keep.brands.join('・') || '未入力'),
      el('dt', {}, 'キープ日'), el('dd', {}, keep.keepDate || '未入力'),
      el('dt', {}, '期限'), el('dd', {}, keep.due || '–'),
      el('dt', {}, 'メモ'), el('dd', {}, keep.memo || '–')),
    el('button', { type: 'button', className: 'primary wide', disabled: visitedToday, onclick: () => act('visit', {}, '来店を記録しました') },
      visitedToday ? '今日の来店は記録済み' : '来店を記録'),
    el('h3', {}, '残量'),
    el('div', { className: 'choices', role: 'group', 'aria-label': '残量' },
      ...REMAIN_CHOICES.map((r) =>
        el('button', { type: 'button', 'aria-pressed': String(keep.remain === r), onclick: () => keep.remain !== r && act('remain', { remain: r }, `残量を ${r} にしました`) }, r))),
    el('div', { className: 'row' },
      el('button', { type: 'button', onclick: () => openNewBottle(keep) }, '新しいボトル'),
      el('button', { type: 'button', onclick: () => openEdit(keep) }, '内容を直す')),
    el('h3', {}, `来店 ${visits.length}回`),
    el('p', { className: 'visits' }, visits.join('　') || 'まだ記録がありません'),
    el('button', { type: 'button', className: 'danger', onclick: () => openFlow(keep) }, 'このボトルを流す'));
}

function brandPicker(selected) {
  const chosen = new Set(selected);
  const node = el('div', { className: 'choices', role: 'group', 'aria-label': '銘柄(複数選べます)' },
    ...state.brands.map((b) =>
      el('button', {
        type: 'button', 'aria-pressed': String(chosen.has(b)),
        onclick: (e) => {
          if (!chosen.delete(b)) chosen.add(b);
          e.currentTarget.setAttribute('aria-pressed', String(chosen.has(b)));
        },
      }, b)));
  return { node, value: () => [...chosen] };
}

const field = (label, input) => el('label', { className: 'field' }, el('span', {}, label), input);
const textInput = (value = '', props = {}) => el('input', { className: 'input', type: 'text', value, autocomplete: 'off', ...props });

function openNewBottle(keep) {
  const brands = brandPicker(keep.brands);
  openSheet('新しいボトル',
    el('p', {}, `No.${keep.no} ${keep.name}`),
    el('p', { className: 'muted' }, 'キープ日が今日になり、期限が4か月後に延びます。残量は ◎ に戻ります。'),
    el('h3', {}, '今キープしている銘柄(複数選べます)'), brands.node,
    el('button', {
      type: 'button', className: 'primary wide',
      onclick: async () => {
        if (await run('newBottle', { target: targetOf(keep), brands: brands.value() }, '新しいボトルを登録しました')) reopen(keep);
      },
    }, '登録する'),
    el('button', { type: 'button', className: 'wide', onclick: () => openKeep(keep) }, 'もどる'));
}

function openEdit(keep) {
  const name = textInput(keep.name, { required: true, maxLength: 60 });
  const kana = textInput(keep.kana, { maxLength: 60 });
  const date = textInput(keep.keepDate.replace(/\//g, '-'), { type: 'date' });
  const memo = el('textarea', { className: 'input', rows: 3, maxLength: 300, value: keep.memo });
  const brands = brandPicker(keep.brands);
  const save = async (e) => {
    e.preventDefault();
    // 変えたところだけ送る(ほかの人が直した欄を古い内容で上書きしないため)
    const fields = {};
    if (name.value.trim() !== keep.name) fields.name = name.value;
    if (kana.value.trim() !== keep.kana) fields.kana = kana.value;
    if (memo.value.trim() !== keep.memo) fields.memo = memo.value;
    if (date.value.replace(/-/g, '/') !== keep.keepDate) fields.keepDate = date.value.replace(/-/g, '/');
    if (brands.value().sort().join() !== [...keep.brands].sort().join()) fields.brands = brands.value();
    if (!Object.keys(fields).length) return openKeep(keep);
    if (await run('edit', { target: targetOf(keep), fields }, '保存しました')) reopen(keep, name.value.trim());
  };
  openSheet('内容を直す',
    el('form', { onsubmit: save },
      field('お客様名', name), field('読み仮名', kana),
      el('h3', {}, '銘柄(複数選べます)'), brands.node,
      field('キープ日(期限は自動で4か月後)', date), field('メモ', memo),
      el('button', { type: 'submit', className: 'primary wide' }, '保存する'),
      el('button', { type: 'button', className: 'wide', onclick: () => openKeep(keep) }, 'もどる')));
}

function openCreate() {
  if (!state.vacant.length) return toast('空いている番号がありません', { error: true });
  const typed = $('query').value.trim();
  const isKana = /^[ぁ-んァ-ヶー\s]+$/.test(typed);
  const isNumber = /^[0-9０-９]+$/.test(typed);
  const name = textInput(isKana || isNumber ? '' : typed, { required: true, maxLength: 60 });
  const kana = textInput(isKana ? typed : '', { maxLength: 60 });
  const memo = el('textarea', { className: 'input', rows: 2, maxLength: 300 });
  const no = el('select', { className: 'input' }, ...state.vacant.map((v) => el('option', { value: v.row }, 'No.' + v.no)));
  const brands = brandPicker([]);
  const similar = el('p', { className: 'warn', hidden: true });
  const check = () => {
    const key = normalize(name.value);
    const hit = key && state.keeps.find((k) => normalize(k.name) === key);
    similar.hidden = !hit;
    if (hit) similar.textContent = `同じ名前が No.${hit.no} にあります。同じお客様なら、そちらの「新しいボトル」を使ってください。`;
  };
  name.addEventListener('input', check);
  check();
  const save = async (e) => {
    e.preventDefault();
    const slot = state.vacant.find((v) => String(v.row) === no.value);
    const fields = { name: name.value, kana: kana.value, memo: memo.value, brands: brands.value() };
    if (await run('create', { target: { ...slot, name: '' }, fields }, `No.${slot.no} に登録しました`)) {
      $('query').value = '';
      render();
      reopen(slot, name.value.trim());
    }
  };
  openSheet('新規のお客様を追加',
    el('form', { onsubmit: save },
      field('番号(空き番)', no), field('お客様名', name), similar, field('読み仮名', kana),
      el('h3', {}, '銘柄(複数選べます)'), brands.node,
      field('メモ', memo),
      el('p', { className: 'muted' }, 'キープ日は今日、期限は4か月後になります。'),
      el('button', { type: 'submit', className: 'primary wide' }, '登録する')));
}

function openFlow(keep) {
  const days = daysLeft(keep);
  openSheet('流しますか?',
    el('div', { className: 'big-no' }, el('small', {}, 'No.'), keep.no),
    el('p', {}, el('strong', {}, keep.name), ' 様'),
    days === null && el('p', { className: 'warn' }, 'キープ日が未入力のため、期限が分かりません。'),
    days !== null && days >= 0 && el('p', { className: 'warn' }, `まだ期限内です(${keep.due} まで)。`),
    keep.memo && el('p', { className: 'warn' }, 'メモ:' + keep.memo),
    el('p', { className: 'muted' }, '流しリストに移り、この番号は空きになります。'),
    el('button', {
      type: 'button', className: 'danger solid wide',
      onclick: async () => {
        if (await run('flow', { target: targetOf(keep) }, `No.${keep.no} を流しました`)) closeSheet();
      },
    }, '流す'),
    el('button', { type: 'button', className: 'wide', onclick: () => openKeep(keep) }, 'やめる'));
}

function openFlowed(item) {
  const own = state.vacant.find((v) => v.no === item.no);
  const visits = visitDates(item.visits);
  const no = el('select', { className: 'input' }, ...state.vacant.map((v) => el('option', { value: v.row }, 'No.' + v.no)));
  if (own) no.value = own.row;
  const restore = async () => {
    const slot = state.vacant.find((v) => String(v.row) === no.value);
    const source = { row: item.row, no: item.no, name: item.name, date: item.date };
    if (await run('restore', { source, target: { ...slot, name: '' } }, `${item.name}：No.${slot.no} に戻しました`)) closeSheet();
  };
  const canRestore = item.name && state.vacant.length > 0;
  openSheet(item.name || '(名前なし)',
    el('div', { className: 'big-no' }, el('small', {}, '元のNo.'), item.no),
    el('dl', {},
      el('dt', {}, '流した日'), el('dd', {}, item.date || '–'),
      el('dt', {}, '銘柄'), el('dd', {}, item.brands.join('・') || '–'),
      el('dt', {}, 'キープ日'), el('dd', {}, item.keepDate || '–'),
      el('dt', {}, '期限'), el('dd', {}, item.due || '–'),
      el('dt', {}, '残量'), el('dd', {}, item.remain || '–'),
      el('dt', {}, 'メモ'), el('dd', {}, item.memo || '–'),
      el('dt', {}, '来店'), el('dd', {}, visits.join('　') || '–')),
    canRestore && el('h3', {}, 'キープに戻す'),
    canRestore && !own && el('p', { className: 'warn' }, `元の No.${item.no} は使用中です。別の番号を選んでください。`),
    canRestore && field('戻す番号', no),
    canRestore && el('p', { className: 'muted' }, 'キープ日と期限は、流す前のまま戻ります。'),
    canRestore && el('button', { type: 'button', className: 'primary wide', onclick: restore }, 'キープに戻す'),
    !item.name && el('p', { className: 'muted' }, 'お客様名が入っていないため、アプリからは戻せません。'));
}

// ---------- 画面の切り替えと起動 ----------
function showTab(name) {
  ['search', 'due', 'flowed', 'history'].forEach((t) => ($('tab-' + t).hidden = t !== name));
  document.querySelectorAll('#tabs button').forEach((b) => {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
}

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('tabs').hidden = false;
  showTab('search');
  render();
}

function showLogin(message) {
  $('login').hidden = false;
  $('loginError').textContent = message || '';
  $('password').focus();
}

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.submitter || $('login').querySelector('button');
  button.disabled = true;
  $('loginError').textContent = '確認しています…';
  try {
    state = await Api.call('load', {}, $('password').value);
    Api.setPassword($('password').value);
    $('password').value = '';
    showApp();
  } catch (err) {
    $('loginError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$('query').addEventListener('input', render);
$('flowedQuery').addEventListener('input', renderFlowed);
$('create').addEventListener('click', openCreate);
$('reload').addEventListener('click', () => (state ? refresh() : location.reload()));
$('staff').addEventListener('change', keepStaff);
document.addEventListener('pointerdown', keepStaff);
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('sheet').addEventListener('close', () => {
  view++; // Esc キーで閉じたとき
  document.body.append(toastBox);
});
// しばらく置いた端末を触ったときに、古い一覧のまま使わないようにする
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && !$('sheet').open) refresh(true);
});
setInterval(() => {
  if (!document.hidden && state && !$('sheet').open) refresh(true);
}, 5 * 60000);

$('demoNote').hidden = !Api.isDemo;
$('demoReset').addEventListener('click', () => {
  Demo.reset();
  refresh();
});

(async () => {
  if (!Api.password()) return showLogin();
  toast('読み込んでいます…', { sticky: true });
  try {
    state = await Api.call('load');
    toastBox.hidden = true;
    showApp();
  } catch (e) {
    toastBox.hidden = true;
    showLogin(e.message);
  }
})();
