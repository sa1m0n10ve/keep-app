// お試しモード用。スプレッドシートのまねをして、本番と同じ gas/Code.gs をブラウザの中で動かす。
// 名前はすべて架空のもの。API_URL を設定すると使われない。
const Demo = (() => {
  const KEY = 'keepapp:demo';
  const PASSWORD = 'demo';
  let book;

  const day = (offset) => {
    const d = new Date(Date.now() + offset * 86400000);
    return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy/MM/dd');
  };

  function initial() {
    const keeps = [
      ['No.', 'お客様名', '読み仮名', 'キープ日', '期限', '来店記録', 'メモ', '残量', 'LINEユーザID', '通知済み日数'],
      ['1', '見本太郎', 'みほんたろう', day(-20), '', 'R8/03/28 05/19 07/09', '常連', '◎', '', ''],
      ['2', '例田商事', 'れいだしょうじ', day(-112), '', 'R8/07/10', '魔王', '△', '', ''],
      ['3', '試山', 'ためしやま', day(-200), '', 'R8/04/24', '森伊蔵　連絡あり月末まで流さない', '〇', '', ''],
      ['4', '', '', '', '', '', '', '', '', ''],
      ['5', '仮野工業', 'かりのこうぎょう', '', '', '', '3Mあり', '', '', ''],
      ['6', '', '', '', '', '', '', '', '', ''],
      ['7', '見本花子', 'ミホンハナコ', day(-60), '', '', '村尾・魔王', '×', '', ''],
      ['7', '', '', '', '', '', '', '', '', ''],
    ];
    for (let n = 8; n <= 20; n++) keeps.push([String(n), '', '', '', '', '', '', '', '', '']);
    return {
      キープリスト: keeps,
      流しリスト: [
        ['キープ番号', 'お客様名', '読み仮名', '流した日', 'キープ日', '期限', '来店記録', 'メモ', '残量', ''],
        ['6', '架空建設', 'かくうけんせつ', day(-30), day(-160), day(-38), 'R8/08/01', '', '△', ''],
        ['2', '見本商店', 'みほんしょうてん', day(-3), day(-130), day(-8), '', '魔王', '×', ''],
        ['12', '', '', day(-40), '', '', '', '', '', ''],
      ],
    };
  }

  // 期限の列は、本番と同じくキープ日から自動計算する(EDATE(キープ日, 4))
  function recalc() {
    book['キープリスト'].forEach((r, i) => {
      if (i === 0) return;
      if (!r[3]) return (r[4] = '');
      const [y, m, d] = r[3].split('/').map(Number);
      const last = new Date(y, m + 4, 0).getDate();
      const due = new Date(y, m + 3, Math.min(d, last));
      r[4] = due.getFullYear() + '/' + pad_(due.getMonth() + 1) + '/' + pad_(due.getDate());
    });
  }

  function sheet(name) {
    const data = () => book[name];
    const width = () => Math.max(...data().map((r) => r.length));
    return {
      getMaxRows: () => 1000,
      getMaxColumns: () => 24,
      getLastRow: () => data().reduce((last, r, i) => (r.some((v) => v !== '') ? i + 1 : last), 0),
      setFrozenRows() {},
      insertRowAfter() {},
      insertColumnAfter() {},
      deleteRow: (n) => data().splice(n - 1, 1),
      getDataRange() {
        return this.getRange(1, 1, Math.max(data().length, 1), Math.max(width(), 1));
      },
      getRange(row, col, rows = 1, cols = 1) {
        return {
          getDisplayValues: () =>
            Array.from({ length: rows }, (_, i) =>
              Array.from({ length: cols }, (_, j) => (data()[row - 1 + i] || [])[col - 1 + j] ?? '')
            ),
          setNumberFormat() {},
          setValues(values) {
            values.forEach((vs, i) =>
              vs.forEach((v, j) => {
                if (name === 'キープリスト' && col + j === 5 && row + i > 1) throw new Error('期限の列に書き込もうとしました');
                while (data().length < row + i) data().push([]);
                const r = data()[row - 1 + i];
                while (r.length < col + j) r.push('');
                // 本番と同じく、「=」で始まると計算され、先頭の ' は表示されない
                r[col - 1 + j] = String(v).startsWith('=') ? '#計算結果' : String(v).replace(/^'/, '');
              })
            );
            recalc();
          },
          setValue(v) {
            this.setValues([[v]]);
          },
        };
      },
    };
  }

  function install() {
    window.Utilities = {
      sleep() {},
      getUuid: () => Date.now().toString(36) + Math.random().toString(36).slice(2),
      formatDate(date, tz, format) {
        const p = {};
        new Intl.DateTimeFormat('en-CA', {
          timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        }).formatToParts(date).forEach((x) => (p[x.type] = x.value));
        return format.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute);
      },
    };
    window.PropertiesService = {
      getScriptProperties: () => ({ getProperty: (k) => ({ SPREADSHEET_ID: 'demo', APP_PASSWORD: PASSWORD })[k] }),
    };
    window.LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
    window.SpreadsheetApp = {
      flush() {},
      openById: () => ({
        getSheetByName: (name) => (book[name] ? sheet(name) : null),
        insertSheet(name) {
          book[name] = [];
          return sheet(name);
        },
      }),
    };
  }

  function reset() {
    book = initial();
    recalc();
    setup();
    localStorage.setItem(KEY, JSON.stringify(book));
  }

  let ready;
  function start() {
    ready = ready || new Promise((resolve, reject) => {
      install();
      const script = document.createElement('script');
      script.src = 'gas/Code.gs';
      script.onerror = () => reject(new Error('gas/Code.gs を読み込めませんでした'));
      script.onload = () => {
        try {
          book = JSON.parse(localStorage.getItem(KEY));
        } catch (e) {
          book = null;
        }
        if (!book) reset();
        resolve();
      };
      document.head.appendChild(script);
    });
    return ready;
  }

  return {
    password: PASSWORD,
    reset,
    async send(body) {
      await start();
      let json;
      try {
        json = { data: handle_(body) };
      } catch (e) {
        json = { error: e.message };
      }
      localStorage.setItem(KEY, JSON.stringify(book));
      return JSON.parse(JSON.stringify(json));
    },
  };
})();
