// お店ごとの設定
const CONFIG = {
  // データ保存先(Apps Script の URL)。空のあいだは、この端末の中だけで動くお試しモードになります
  API_URL: 'https://script.google.com/macros/s/AKfycbwbCvkOI1fZccS44jqSYq7AJDtTTB_uSOXKbs4IaA79Xj_bSLsnUGpuu1ZACFfUFq4e/exec',

  // 期限が「もうすぐ」と表示される日数
  SOON_DAYS: 14,

  // 担当者の選択を自動で外すまでの時間(分)。共用端末で、前の人の名前のまま記録されるのを防ぐ
  STAFF_RESET_MINUTES: 10,
};
