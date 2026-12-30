// データの読み書き窓口
const Api = (() => {
  const PASSWORD_KEY = 'keepapp:password';
  const isDemo = !CONFIG.API_URL;

  function password() {
    if (isDemo) return Demo.password;
    try {
      return localStorage.getItem(PASSWORD_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function setPassword(value) {
    try {
      if (value) localStorage.setItem(PASSWORD_KEY, value);
      else localStorage.removeItem(PASSWORD_KEY);
    } catch (e) {
      // 覚えられない端末では、開くたびに入力してもらう
    }
  }

  async function send(body) {
    if (isDemo) return Demo.send(body);
    let res;
    try {
      res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        // Apps Script は text/plain で送ると事前確認(プリフライト)なしで受け取れる
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new Error('通信できませんでした。電波を確認して、読み込み直してください');
    }
    if (!res.ok) throw new Error('通信に失敗しました (' + res.status + ')');
    return res.json();
  }

  // どの操作も、終わったあとの最新の一覧が返ってくる
  async function call(action, payload = {}, pw = password()) {
    const json = await send({ ...payload, action, password: pw });
    if (json.error) throw new Error(json.error);
    return json.data;
  }

  return { isDemo, call, password, setPassword };
})();
