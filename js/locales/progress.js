/* Whole-job progress: remaining time ({time} is a localized duration such as
 * "3 min") and the export/conversion step after fitting. */
(function () {
  const text = {
    en: ['{time} left', 'Finishing'],
    'zh-CN': ['剩余 {time}', '正在完成'],
    'zh-TW': ['剩餘 {time}', '正在完成'],
    ja: ['残り {time}', '仕上げ中'],
    ko: ['{time} 남음', '마무리 중'],
    fr: ['encore {time}', 'Finalisation'],
    de: ['noch {time}', 'Abschluss'],
    es: ['quedan {time}', 'Finalizando'],
    pt: ['faltam {time}', 'Finalizando'],
    ru: ['осталось {time}', 'Завершение'],
    th: ['เหลือ {time}', 'กำลังเสร็จสิ้น'],
    vi: ['còn {time}', 'Đang hoàn tất'],
    id: ['sisa {time}', 'Menyelesaikan'],
    tr: ['{time} kaldı', 'Tamamlanıyor'],
    it: ['mancano {time}', 'Completamento'],
  };
  for (const [locale, values] of Object.entries(text)) {
    const target = window.LOCALES[locale];
    if (target) ['progress.left', 'progress.finishing'].forEach((key, index) => { target[key] = values[index]; });
  }
})();
