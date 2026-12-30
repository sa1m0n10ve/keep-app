/**
 * キープ管理アプリ:スプレッドシート側のスクリプト
 *
 * シートに付いている既存の Apps Script とは別の、新しいプロジェクトに貼り付けて使う
 * (既存のスクリプトにも doPost があり、同じプロジェクトに入れるとぶつかるため)。
 * 使い方は README.md。スクリプト プロパティに次の2つが必要:
 *   SPREADSHEET_ID … 使うスプレッドシートのID
 *   APP_PASSWORD   … アプリを開くときのパスワード
 */

var SHEET = {
  keeps: 'キープリスト',
  flowed: '流しリスト',
  visits: '来店ログ',
  history: '操作履歴',
  staff: '担当者',
};

var BRANDS = ['村尾', '魔王', '森伊蔵'];
var REMAINS = ['◎', '〇', '△', '×'];
var TZ = 'Asia/Tokyo';

// キープリストの見出し。期限(due)はシート側の数式が全行を計算しているので、
// 絶対に書き込まない(1マスでも書くと、列全体がエラーになる)
var COL = {
  no: 'No.',
  name: 'お客様名',
  kana: '読み仮名',
  keepDate: 'キープ日',
  due: '期限',
  visits: '来店記録',
  memo: 'メモ',
  remain: '残量',
  brands: '銘柄',
  lineId: 'LINEユーザID',
  notified: '通知済み日数',
};
var CLEARABLE = ['name', 'kana', 'keepDate', 'visits', 'memo', 'remain', 'brands', 'lineId', 'notified'];

// ---------- 最初に1回だけ実行する ----------
function setup() {
  var ss = book_();
  ensureSheet_(ss, SHEET.visits, ['ID', '来店日', 'No.', 'お客様名', '担当', '記録日時']);
  ensureSheet_(ss, SHEET.history, ['ID', '日時', 'No.', 'お客様名', '操作', '担当', '状態', 'データ(さわらない)']);
  ensureSheet_(ss, SHEET.staff, ['名前']);
  ensureColumn_(ss.getSheetByName(SHEET.keeps), COL.brands);
  ensureColumn_(ss.getSheetByName(SHEET.flowed), COL.brands);
  fillBrandsFromMemo_(ss);
}

function ensureSheet_(ss, name, header) {
  if (ss.getSheetByName(name)) return;
  var sheet = ss.insertSheet(name);
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).setNumberFormat('@');
  sheet.getRange(1, 1, 1, header.length).setValues([header]);
  sheet.setFrozenRows(1);
}

// 見出しがなければ、いちばん右の見出しの隣に足す
function ensureColumn_(sheet, title) {
  var header = header_(sheet);
  if (header.indexOf(title) !== -1) return;
  var col = 0;
  header.forEach(function (h, i) {
    if (h !== '') col = i + 1;
  });
  if (col + 1 > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
  sheet.getRange(1, col + 1).setValue(title);
}

// メモに銘柄が書いてある行だけ、銘柄の列にも入れる(メモは変えない)。
// 「村尾空　魔王有」のように残りの有無が混ざったものは、手で選んでもらう
function fillBrandsFromMemo_(ss) {
  var table = keepTable_(ss);
  table.rows.forEach(function (row) {
    if (row.name === '' || row.brands !== '' || /[空無]/.test(row.memo)) return;
    var found = /3M|３M/.test(row.memo)
      ? BRANDS
      : BRANDS.filter(function (b) {
          return row.memo.indexOf(b) !== -1;
        });
    if (found.length) table.sheet.getRange(row.row, table.cols.brands).setValue(found.join('・'));
  });
}

// ---------- アプリからの通信の入口 ----------
function doPost(e) {
  var result;
  try {
    var req = JSON.parse(e.postData.contents);
    result = { data: handle_(req) };
  } catch (err) {
    result = { error: err.message || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('keep-app is running');
}

function handle_(req) {
  requirePassword_(req); // お客様の名前を扱うので、見るだけでも必要
  if (req.action === 'load') return load_(book_());

  var actions = {
    visit: visit_,
    remain: remain_,
    newBottle: newBottle_,
    edit: edit_,
    create: create_,
    flow: flow_,
    restore: restore_,
    undo: undo_,
  };
  if (!Object.prototype.hasOwnProperty.call(actions, req.action)) throw new Error('不明な操作です');
  return withLock_(function () {
    var ss = book_();
    actions[req.action](ss, req);
    SpreadsheetApp.flush();
    return load_(ss);
  });
}

function requirePassword_(req) {
  var password = PropertiesService.getScriptProperties().getProperty('APP_PASSWORD');
  if (!password) throw new Error('パスワードが設定されていません(スクリプト プロパティ APP_PASSWORD)');
  if (String(req.password || '') !== password) {
    Utilities.sleep(1000); // 総当たりで試されにくくする
    throw new Error('パスワードが違います');
  }
}

function book_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('スプレッドシートが設定されていません(スクリプト プロパティ SPREADSHEET_ID)');
  return SpreadsheetApp.openById(id);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ---------- 読み取り ----------
function header_(sheet) {
  return sheet
    .getRange(1, 1, 1, sheet.getMaxColumns())
    .getDisplayValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
}

function keepTable_(ss) {
  var sheet = ss.getSheetByName(SHEET.keeps);
  if (!sheet) throw new Error('「' + SHEET.keeps + '」シートがありません');
  var values = sheet.getDataRange().getDisplayValues();
  var header = values[0].map(function (h) {
    return String(h).trim();
  });
  var cols = {};
  Object.keys(COL).forEach(function (key) {
    cols[key] = header.indexOf(COL[key]) + 1; // 見つからなければ 0
  });
  ['no', 'name', 'kana', 'keepDate', 'due', 'visits', 'memo', 'remain', 'brands'].forEach(function (key) {
    if (!cols[key]) throw new Error('「' + COL[key] + '」の列が見つかりません(見出しを確認してください)');
  });
  var rows = values.slice(1).map(function (value, i) {
    return toRow_(value, i + 2, cols);
  });
  return { sheet: sheet, cols: cols, rows: rows };
}

function toRow_(value, rowNumber, cols) {
  var row = { row: rowNumber };
  Object.keys(cols).forEach(function (key) {
    var text = cols[key] ? String(value[cols[key] - 1]).trim() : '';
    row[key] = key === 'keepDate' || key === 'due' ? dateText_(text) : text;
  });
  return row;
}

function load_(ss) {
  var rows = keepTable_(ss).rows.filter(function (row) {
    return row.no !== '';
  });
  return {
    today: today_(),
    brands: BRANDS,
    staff: ss
      .getSheetByName(SHEET.staff)
      .getDataRange()
      .getDisplayValues()
      .slice(1)
      .map(function (r) {
        return String(r[0]).trim();
      })
      .filter(Boolean),
    keeps: rows.filter(isUsed_).map(function (r) {
      return {
        row: r.row,
        no: r.no,
        name: r.name,
        kana: r.kana,
        keepDate: r.keepDate,
        due: r.due,
        visits: r.visits,
        memo: r.memo,
        remain: r.remain,
        brands: splitBrands_(r.brands),
      };
    }),
    vacant: rows
      .filter(function (r) {
        return !isUsed_(r);
      })
      .map(function (r) {
        return { row: r.row, no: r.no };
      }),
    flowed: flowedTable_(ss).items.map(function (item) {
      item.brands = splitBrands_(item.brands);
      return item;
    }),
    history: loadHistory_(ss),
  };
}

// 番号以外に何か入っている行は、使用中とみなす
function isUsed_(row) {
  return CLEARABLE.some(function (key) {
    return row[key] !== '';
  });
}

function loadHistory_(ss) {
  var sheet = ss.getSheetByName(SHEET.history);
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var first = Math.max(2, last - 49);
  return sheet
    .getRange(first, 1, last - first + 1, 7)
    .getDisplayValues()
    .map(function (r) {
      return { id: r[0], at: r[1], no: r[2], name: r[3], label: r[4], staff: r[5], undone: r[6] !== '' };
    })
    .reverse();
}

// ---------- 日付など ----------
function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd');
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd HH:mm');
}

function pad_(n) {
  return (Number(n) < 10 ? '0' : '') + Number(n);
}

function dateText_(text) {
  var m = String(text).match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  return m ? m[1] + '/' + pad_(m[2]) + '/' + pad_(m[3]) : String(text);
}

function checkDate_(text) {
  text = dateText_(text);
  var m = text.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  var d = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!d || d.getMonth() + 1 !== Number(m[2])) throw new Error('日付の形式が正しくありません');
  return text;
}

// 来店記録は今までの書き方に合わせる。「R8/03/28 05/19」のように、年は最初と年が変わったときだけ書く
function addVisit_(text, today) {
  var p = today.split('/');
  var year = Number(p[0]) - 2018; // 令和
  var day = p[1] + '/' + p[2];
  var current = null;
  var dates = [];
  text.split(/[\s,、]+/).forEach(function (token) {
    var m = token.match(/^(?:R(\d{1,2})\/)?(\d{1,2})\/(\d{1,2})$/);
    if (!m) return;
    if (m[1]) current = Number(m[1]);
    dates.push(current + '/' + pad_(m[2]) + '/' + pad_(m[3]));
  });
  if (dates.indexOf(year + '/' + day) !== -1) throw new Error('今日の来店はもう記録されています');
  return (text ? text + ' ' : '') + (current === year ? day : 'R' + year + '/' + day);
}

function splitBrands_(text) {
  return String(text)
    .split(/[・,、\s]+/)
    .filter(Boolean);
}

function checkBrands_(list) {
  return BRANDS.filter(function (b) {
    return (list || []).indexOf(b) !== -1;
  }).join('・');
}

function cleanText_(text, max) {
  return String(text || '').trim().slice(0, max);
}

// ---------- 書き込みの共通処理 ----------
// 「=」で始まる文字は、書式を文字列にしても数式として計算されてしまう。先頭に ' を付けると文字のまま入る
function literal_(value) {
  return /^[=+]/.test(String(value)) ? "'" + value : value;
}

// 番号が重複している行があるので、行・番号・名前の3つで確かめる。
// 画面を開いたあとにシートの並びが変わっていたら、番号と名前で探し直す
function findRow_(table, target) {
  var same = function (row) {
    return row.no === String(target.no) && row.name === String(target.name || '');
  };
  var hits = table.rows.filter(same);
  var exact = hits.filter(function (row) {
    return row.row === Number(target.row);
  });
  if (exact.length) return exact[0];
  if (hits.length === 1) return hits[0];
  throw new Error('シートの内容が変わっています。最新の情報を読み込んでから、もう一度操作してください');
}

function setFields_(table, rowNumber, fields) {
  Object.keys(fields).forEach(function (key) {
    if (CLEARABLE.indexOf(key) === -1 || !table.cols[key]) return;
    var cell = table.sheet.getRange(rowNumber, table.cols[key]);
    // 日付以外は、「07/09」などが変換されないよう文字列として入れる
    if (key !== 'keepDate') cell.setNumberFormat('@');
    cell.setValue(literal_(fields[key]));
  });
}

// 変更して、元に戻せるように前後の値を操作履歴へ残す
function change_(ss, req, label, table, row, fields, extra) {
  var before = {};
  Object.keys(fields).forEach(function (key) {
    if (fields[key] !== row[key]) before[key] = row[key];
  });
  if (!Object.keys(before).length) throw new Error('変更はありません');
  var after = {};
  Object.keys(before).forEach(function (key) {
    after[key] = fields[key];
  });
  setFields_(table, row.row, after);

  var data = extra || {};
  data.row = row.row;
  data.before = before;
  data.after = after;
  var name = fields.name || row.name;
  appendRow_(ss.getSheetByName(SHEET.history), [
    Utilities.getUuid(), now_(), row.no, name, label, cleanText_(req.staff, 20), '', JSON.stringify(data),
  ]);
}

function appendRow_(sheet, values) {
  var rowNumber = sheet.getLastRow() + 1;
  if (rowNumber > sheet.getMaxRows()) sheet.insertRowAfter(sheet.getMaxRows());
  var range = sheet.getRange(rowNumber, 1, 1, values.length);
  range.setNumberFormat('@');
  range.setValues([values.map(literal_)]);
}

function deleteById_(sheet, id) {
  var values = sheet.getDataRange().getDisplayValues();
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][0] === id) {
      sheet.deleteRow(i + 1);
      return;
    }
  }
}

// ---------- 操作 ----------
function visit_(ss, req) {
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  var today = today_();
  var visits = addVisit_(row.visits, today);
  var id = Utilities.getUuid();
  change_(ss, req, '来店', table, row, { visits: visits }, { visitId: id });
  appendRow_(ss.getSheetByName(SHEET.visits), [id, today, row.no, row.name, cleanText_(req.staff, 20), now_()]);
}

function remain_(ss, req) {
  if (REMAINS.indexOf(req.remain) === -1) throw new Error('残量の値が正しくありません');
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  change_(ss, req, '残量 ' + (row.remain || '未入力') + '→' + req.remain, table, row, { remain: req.remain });
}

// 新しいボトルを入れたとき:キープ日が今日になり、期限はシートの数式で4か月後になる
function newBottle_(ss, req) {
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  change_(ss, req, '新しいボトル', table, row, {
    keepDate: today_(),
    remain: '◎',
    brands: checkBrands_(req.brands),
    notified: '',
  });
}

function edit_(ss, req) {
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  var input = req.fields || {};
  var fields = {};
  if ('name' in input) {
    fields.name = cleanText_(input.name, 60);
    if (!fields.name) throw new Error('お客様名を入れてください');
  }
  if ('kana' in input) fields.kana = cleanText_(input.kana, 60);
  if ('memo' in input) fields.memo = cleanText_(input.memo, 300);
  if ('brands' in input) fields.brands = checkBrands_(input.brands);
  if ('keepDate' in input) fields.keepDate = input.keepDate ? checkDate_(input.keepDate) : '';
  change_(ss, req, '内容の修正', table, row, fields);
}

function create_(ss, req) {
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  if (isUsed_(row)) throw new Error('No.' + row.no + ' はもう使われています。別の番号を選んでください');
  var input = req.fields || {};
  var name = cleanText_(input.name, 60);
  if (!name) throw new Error('お客様名を入れてください');
  change_(ss, req, '新規キープ', table, row, {
    name: name,
    kana: cleanText_(input.kana, 60),
    memo: cleanText_(input.memo, 300),
    brands: checkBrands_(input.brands),
    keepDate: today_(),
    remain: '◎',
  });
}

// 流しリストに写してから、キープリストの行を空ける(番号は残す)
function flow_(ss, req) {
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  var today = today_();
  var source = { 'キープ番号': row.no, '流した日': today };
  ['name', 'kana', 'keepDate', 'due', 'visits', 'memo', 'remain', 'brands'].forEach(function (key) {
    source[COL[key]] = row[key];
  });
  addFlowed_(ss, source);

  var cleared = {};
  CLEARABLE.forEach(function (key) {
    cleared[key] = '';
  });
  change_(ss, req, '流した', table, row, cleared, { flowed: { no: row.no, name: row.name, date: today } });
}

// 流しリストから戻す。元の番号が使われていれば、画面で選んだ別の空き番に入れる
function restore_(ss, req) {
  var from = findFlowed_(ss, req.source || {});
  if (!from) throw new Error('流しリストの内容が変わっています。最新の情報を読み込んでから、もう一度操作してください');
  var item = from.item;
  if (!item.name) throw new Error('お客様名が入っていないため、戻せません');
  var table = keepTable_(ss);
  var row = findRow_(table, req.target);
  if (isUsed_(row)) throw new Error('No.' + row.no + ' はもう使われています。別の番号を選んでください');
  change_(ss, req, '流しリストから戻した', table, row, {
    name: item.name,
    kana: item.kana,
    keepDate: item.keepDate,
    visits: item.visits,
    memo: item.memo,
    remain: item.remain,
    brands: item.brands,
  }, { restored: from.source });
  from.sheet.deleteRow(item.row);
}

function flowedTable_(ss) {
  var sheet = ss.getSheetByName(SHEET.flowed);
  var values = sheet.getDataRange().getDisplayValues();
  var header = values[0].map(function (h) {
    return String(h).trim();
  });
  if (header.indexOf('キープ番号') === -1) throw new Error('流しリストに「キープ番号」の列がありません');
  var pick = function (value, title) {
    var index = header.indexOf(title);
    return index === -1 ? '' : String(value[index]).trim();
  };
  var items = values.slice(1).map(function (value, i) {
    var item = { row: i + 2, no: pick(value, 'キープ番号'), date: dateText_(pick(value, '流した日')) };
    ['name', 'kana', 'keepDate', 'due', 'visits', 'memo', 'remain', 'brands'].forEach(function (key) {
      var text = pick(value, COL[key]);
      item[key] = key === 'keepDate' || key === 'due' ? dateText_(text) : text;
    });
    return item;
  });
  return { sheet: sheet, header: header, values: values, items: items.filter(function (item) {
    return item.no !== '' || item.name !== '';
  }) };
}

function addFlowed_(ss, source) {
  var table = flowedTable_(ss);
  var sheet = table.sheet;
  var target = table.items.length ? table.items[table.items.length - 1].row + 1 : 2;
  if (target > sheet.getMaxRows()) sheet.insertRowAfter(sheet.getMaxRows());
  table.header.forEach(function (title, i) {
    if (!title || source[title] === undefined) return;
    var cell = sheet.getRange(target, i + 1);
    if (title === COL.visits || title === COL.memo) cell.setNumberFormat('@');
    cell.setValue(literal_(source[title]));
  });
}

// 番号・名前・流した日の3つが同じ行を探す。行番号も分かっていれば、その行を優先する
function findFlowed_(ss, key) {
  var table = flowedTable_(ss);
  var hits = table.items.filter(function (item) {
    return item.no === String(key.no) && item.name === String(key.name) && item.date === String(key.date);
  });
  if (!hits.length) return null;
  var item = hits.filter(function (hit) {
    return hit.row === Number(key.row);
  })[0] || hits[hits.length - 1];
  var source = {};
  table.header.forEach(function (title, i) {
    if (title) source[title] = String(table.values[item.row - 1][i]);
  });
  return { sheet: table.sheet, item: item, source: source };
}

function undo_(ss, req) {
  var sheet = ss.getSheetByName(SHEET.history);
  var values = sheet.getDataRange().getDisplayValues();
  var index = -1;
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][0] === String(req.id)) {
      index = i;
      break;
    }
  }
  if (index === -1) throw new Error('操作が見つかりません');
  if (values[index][6] !== '') throw new Error('この操作はもう元に戻されています');
  var data = JSON.parse(values[index][7]);

  // その操作のあとに同じところが変わっていたら、新しい内容を消さないために止める
  var table = keepTable_(ss);
  var candidates = table.rows.filter(function (row) {
    return (
      row.no === values[index][2] &&
      Object.keys(data.after).every(function (key) {
        return row[key] === data.after[key];
      })
    );
  });
  var exact = candidates.filter(function (row) {
    return row.row === data.row;
  });
  var row = exact[0] || (candidates.length === 1 ? candidates[0] : null);
  if (!row) throw new Error('この操作のあとに内容が変わっているため、元に戻せません');

  var flowed = data.flowed && findFlowed_(ss, data.flowed);
  if (data.flowed && !flowed) throw new Error('流しリストにもうないため、元に戻せません(すでに戻した可能性があります)');

  setFields_(table, row.row, data.before);
  if (data.visitId) deleteById_(ss.getSheetByName(SHEET.visits), data.visitId);
  if (flowed) flowed.sheet.deleteRow(flowed.item.row);
  if (data.restored) addFlowed_(ss, data.restored);
  sheet.getRange(index + 1, 7).setValue('取消 ' + now_());
}
