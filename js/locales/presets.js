/* Fitting preset strings for all fifteen supported locales. */
(function(){
  const keys=['presets.title','presets.primevalDesc','presets.splatDesc','presets.pixelDesc','presets.auto','presets.advanced','presets.custom','fitting.primitives'];
  const text={
    en:['Preset','Sharper shapes, GIA and Lua export','Softer look, fastest, Lua export only','Pixel art and small images','Auto','Advanced options','Custom','Primitives'],
    'zh-CN':['预设','图形更清晰，可导出 GIA 和 Lua','效果更柔和，速度最快，仅可导出 Lua','像素画和小图','自动','高级选项','自定义','基本图形'],
    'zh-TW':['預設','圖形更清晰，可匯出 GIA 和 Lua','效果更柔和，速度最快，僅可匯出 Lua','像素畫和小圖','自動','進階選項','自訂','基本圖形'],
    ja:['プリセット','よりくっきりした図形、GIA と Lua 出力','柔らかい仕上がり、最速、Lua 出力のみ','ドット絵と小さな画像','自動','詳細設定','カスタム','プリミティブ'],
    ko:['프리셋','더 선명한 도형, GIA 및 Lua 내보내기','부드러운 느낌, 가장 빠름, Lua 내보내기만 가능','픽셀 아트와 작은 이미지','자동','고급 옵션','사용자 지정','프리미티브'],
    fr:['Préréglage','Formes plus nettes, export GIA et Lua','Rendu plus doux, le plus rapide, export Lua uniquement','Pixel art et petites images','Auto','Options avancées','Personnalisé','Primitives'],
    de:['Voreinstellung','Schärfere Formen, GIA- und Lua-Export','Weicherer Look, am schnellsten, nur Lua-Export','Pixel-Art und kleine Bilder','Auto','Erweiterte Optionen','Angepasst','Primitive'],
    es:['Preajuste','Formas más nítidas, exporta GIA y Lua','Aspecto más suave, el más rápido, solo exporta Lua','Pixel art e imágenes pequeñas','Auto','Opciones avanzadas','Personalizado','Primitivas'],
    pt:['Predefinição','Formas mais nítidas, exporta GIA e Lua','Visual mais suave, o mais rápido, exporta só Lua','Pixel art e imagens pequenas','Auto','Opções avançadas','Personalizado','Primitivas'],
    ru:['Пресет','Более чёткие фигуры, экспорт в GIA и Lua','Мягче, быстрее всех, экспорт только в Lua','Пиксель-арт и маленькие изображения','Авто','Дополнительные параметры','Изменено','Примитивы'],
    th:['พรีเซ็ต','รูปทรงคมชัดกว่า ส่งออก GIA และ Lua','ดูนุ่มนวลกว่า เร็วที่สุด ส่งออกได้เฉพาะ Lua','ภาพพิกเซลอาร์ตและภาพขนาดเล็ก','อัตโนมัติ','ตัวเลือกขั้นสูง','กำหนดเอง','รูปทรงพื้นฐาน'],
    vi:['Thiết lập sẵn','Hình sắc nét hơn, xuất GIA và Lua','Mềm mại hơn, nhanh nhất, chỉ xuất Lua','Ảnh pixel và ảnh nhỏ','Tự động','Tùy chọn nâng cao','Tùy chỉnh','Hình cơ bản'],
    id:['Preset','Bentuk lebih tajam, ekspor GIA dan Lua','Tampilan lebih halus, tercepat, hanya ekspor Lua','Pixel art dan gambar kecil','Otomatis','Opsi lanjutan','Kustom','Primitif'],
    tr:['Hazır ayar','Daha net şekiller, GIA ve Lua dışa aktarımı','Daha yumuşak görünüm, en hızlı, yalnızca Lua dışa aktarımı','Piksel sanatı ve küçük görseller','Otomatik','Gelişmiş seçenekler','Özel','Temel şekiller'],
    it:['Preimpostazione','Forme più nitide, export GIA e Lua','Aspetto più morbido, il più veloce, solo export Lua','Pixel art e immagini piccole','Auto','Opzioni avanzate','Personalizzato','Primitive']
  };
  for(const [lang,values] of Object.entries(text))keys.forEach((key,i)=>{window.LOCALES[lang][key]=values[i];});
})();
