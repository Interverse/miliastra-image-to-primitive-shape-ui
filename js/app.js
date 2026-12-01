/*
 * app.js — main controller for the static Shaper port.
 *
 * Views: upload+batch queue, per-job result, GIA mode conversion.
 * Jobs run in dedicated Web Workers (one per job, pooled), so multiple
 * images are processed concurrently on separate CPU cores.
 */
"use strict";

(function () {
  const $ = (id) => document.getElementById(id);
  const t = (key, params) => I18N.t(key, params);

  /* ════════════════════ presets (from web/upload.js) ════════════════════ */

  const PRESETS = {
    circle: [
      { key: "coin", hintKey: "preset.hint.defaultCircle", type_id: 10005009, size: 1.0 },
      { key: "electro_badge", hintKey: "preset.hint.lowLoad", type_id: 20001281, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "pyro_badge", hintKey: "preset.hint.lowLoad", type_id: 20001282, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "dendro_badge", hintKey: "preset.hint.lowLoad", type_id: 20001283, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "cryo_badge", hintKey: "preset.hint.lowLoad", type_id: 20001284, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "geo_badge", hintKey: "preset.hint.lowLoad", type_id: 20001285, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "hydro_badge", hintKey: "preset.hint.lowLoad", type_id: 20001286, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "anemo_badge", hintKey: "preset.hint.lowLoad", type_id: 20001287, size: 0.3, rot_z: 90, rot_y_add: 90 },
      { key: "custom", hintKey: "preset.hint.custom" },
    ],
    rect: [
      { key: "wood_box", hintKey: "preset.hint.commonRect", type_id: 20001224, size: 1.0 },
      { key: "geo_cube", hintKey: "preset.hint.blocky", type_id: 20001034, size: 5.0 },
      { key: "wood_box_green", hintKey: "preset.hint.coloredBox", type_id: 20001237, size: 1.5 },
      { key: "wood_box_blue", hintKey: "preset.hint.coloredBox", type_id: 20001238, size: 1.5 },
      { key: "wood_box_purple", hintKey: "preset.hint.coloredBox", type_id: 20001239, size: 1.5 },
      { key: "stone_wall_yellow", hintKey: "preset.hint.wallStack", type_id: 20001869, size: 3.0 },
      { key: "stone_wall_red", hintKey: "preset.hint.wallStack", type_id: 20001870, size: 3.0 },
      { key: "stone_wall_gray", hintKey: "preset.hint.wallStack", type_id: 20001872, size: 3.0 },
      { key: "water_cube", hintKey: "preset.hint.commonCube", type_id: 20001874, size: 1.0 },
      { key: "cream_cube", hintKey: "preset.hint.commonCube", type_id: 20001875, size: 1.0 },
      { key: "solid_cube_dark_blue", hintKey: "preset.hint.commonCube", type_id: 20001876, size: 1.0 },
      { key: "ice_cube", hintKey: "preset.hint.commonCube", type_id: 20001877, size: 1.0 },
      { key: "fire_cube", hintKey: "preset.hint.commonCube", type_id: 20001878, size: 1.0 },
      { key: "electro_cube", hintKey: "preset.hint.commonCube", type_id: 20001879, size: 1.0 },
      { key: "wood_low_cabinet", hintKey: "preset.hint.longRect", type_id: 20001082, size: 1.0 },
      { key: "block_cube_wood", hintKey: "preset.hint.bigBlock", type_id: 20001096, size: 6.0 },
      { key: "block_cube_dark", hintKey: "preset.hint.bigBlock", type_id: 20001097, size: 6.0 },
      { key: "block_cube_light", hintKey: "preset.hint.bigBlock", type_id: 20001100, size: 6.0 },
      { key: "stone_ceiling_white", hintKey: "preset.hint.bigPlatform", type_id: 20002146, size: 5.0 },
      { key: "wood_ceiling_black", hintKey: "preset.hint.bigPlatform", type_id: 20002121, size: 5.0 },
      { key: "green_platform", hintKey: "preset.hint.bigPlatform", type_id: 10005014, size: 5.0 },
      { key: "custom", hintKey: "preset.hint.custom" },
    ],
  };

  function presetName(shape, key) { return t(`preset.${shape}.${key}`); }
  function getPresetList(shape) { return PRESETS[shape] || PRESETS.circle; }
  function getPreset(shape, key) {
    return getPresetList(shape).find((p) => p.key === key) || getPresetList(shape)[0];
  }

  const DEFAULT_IMAGE_ASSET_REFS = { rectangle: 100001, ellipse: 100002, triangle: 100003 };

  /* ════════════════════ language selector ════════════════════ */

  const langSelect = $("langSelect");
  I18N.LANGUAGES.forEach((lang) => {
    const opt = document.createElement("option");
    opt.value = lang.code;
    opt.textContent = lang.name;
    langSelect.appendChild(opt);
  });
  I18N.init();
  langSelect.value = I18N.lang;
  langSelect.addEventListener("change", () => I18N.setLang(langSelect.value));
  I18N.onChange((code) => { langSelect.value = code; });

  /* ════════════════════ view + mode switching ════════════════════ */

  let currentMode = "fill";     // fill | outline
  let pendingFiles = [];   // [{file, url, focus:{automatic, areas}}]
  let activeView = "upload";    // upload | result | classic

  function setView(view) {
    if(view!=="upload")animationSource.stop();
    if(view!=="result"&&R?.job.historyDirty)saveHistory(R.job);
    activeView = view;
    $("viewUpload").classList.toggle("active", view === "upload");
    $("viewResult").classList.toggle("active", view === "result");
    $("viewClassic").classList.toggle("active", view === "classic");
    updateSubtitle();
  }

  function updateSubtitle() {
    const subtitle = $("topbarSubtitle");
    if (activeView === "classic") subtitle.textContent = t("topbar.subtitle.classic");
    else subtitle.textContent = t(currentMode === "fill" ? "fitting.subtitle" : "topbar.subtitle.outline");
  }

  function setMode(mode) {
    currentMode = mode;
    $("fillParams").hidden = mode !== "fill";
    $("outlineParams").hidden = mode !== "outline";
    $("fillShapeSection").hidden = mode !== "fill";
    $("primitiveListSection").hidden = mode !== "outline";
    $("shapeSectionTitle").textContent = t(mode === "fill" ? "shapes.sectionTitle.fill" : "shapes.sectionTitle.outline");
    $("shapeHint").textContent = mode === "fill" ? t("fitting.shapeHint") : "";
    if (mode === "outline") ensureOutlineDefault();
    updateSubtitle();
    updatePrimitiveEmptyState();
  }

  $("homeLink").addEventListener("click", (e) => { e.preventDefault(); setView("upload"); });
  $("btnBackToJobs").addEventListener("click", () => setView("upload"));

  I18N.onChange(() => {
    updateSubtitle();
    $("shapeSectionTitle").textContent = t(currentMode === "fill" ? "shapes.sectionTitle.fill" : "shapes.sectionTitle.outline");
    $("shapeHint").textContent = currentMode === "fill" ? t("fitting.shapeHint") : "";
    refreshPrimitiveCardsI18n();
    syncShapeLabels();
    updatePrimitiveEmptyState();
    renderJobs();
    updateUploadReady();
    if (activeView === "result" && shownJob) showResult(shownJob, true);
  });

  /* ════════════════════ sliders ════════════════════ */

  function setSliderValue(id, formatter) {
    const input = $(id);
    const value = $(id + "Val");
    if (!input || !value) return;
    const render = () => { value.textContent = formatter ? formatter(input.value) : input.value; };
    render();
    input.addEventListener("input", render);
  }

  function updateSliderFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const value = Number(input.value) || 0;
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--slider-fill", percent + "%");
  }

  setSliderValue("numPrims");
  setSliderValue("imageScale");
  setSliderValue("outputAlpha", (v) => v + "%");
  ["olPrimSize", "olSpacing", "olPrecision"].forEach((id) => setSliderValue(id));
  document.querySelectorAll('input[type="range"]').forEach((input) => {
    updateSliderFill(input);
    input.addEventListener("input", () => updateSliderFill(input));
  });

  const numPrimsSlider = $("numPrims");
  const numPrimsManual = $("numPrimsManual");
  // Shape count picked on the preset panel; kept across method changes until a count is typed.
  let countPreset=null;
  const animationSource=AnimationUI.createSource();let animationInputActive=false,animationMethod='splat';
  // GIF/video can be fitted with Splat (default) or Primeval only.
  const ANIMATION_METHODS=['splat','primeval','pixel'];
  function validControlCount(input) {
    input.setCustomValidity("");
    const value=Number(input.value);
    if(input.value!==""&&(!Number.isSafeInteger(value)||value<Number(input.min)))input.setCustomValidity(t("compression.invalidBudget",{min:input.min}));
    return input.reportValidity();
  }
  numPrimsSlider.addEventListener("input", () => {
    numPrimsManual.value = numPrimsSlider.value;
    $("numPrimsVal").textContent = numPrimsSlider.value;
  });
  for(const input of [numPrimsSlider,numPrimsManual])input.addEventListener("input",event=>{if(event.isTrusted)countPreset=null;});
  numPrimsManual.addEventListener("input", () => {
    numPrimsManual.setCustomValidity("");
    const value = Number(numPrimsManual.value);
    if (Number.isSafeInteger(value) && value >= Number(numPrimsManual.min)) {
      numPrimsSlider.max=String(Math.max(Number(numPrimsSlider.max),value));
      numPrimsSlider.value = String(value);
      updateSliderFill(numPrimsSlider);
    }
    $("numPrimsVal").textContent = numPrimsManual.value || numPrimsSlider.value;
  });

  /* origin radio */
  document.querySelectorAll('input[name="originType"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      $("originCustomRow").hidden = document.querySelector('input[name="originType"]:checked').value !== "custom";
    });
  });

  /* ════════════════════ shape checkboxes ════════════════════ */

  const shapePairs = [["Circle","circle"],["Rect","rect"],["Triangle","triangle"],["Mixed","mixed"]];
  function selectedFitShape(prefix="") {
    return shapePairs.find(([id])=>$(prefix ? "retryShape"+id : "shape"+id).checked)?.[1] || "triangle";
  }
  const fillShapeInputs = Array.from(document.querySelectorAll("#legacyShapeChecks input"));
  function orderFitShapes(prefix, method) {
    const container = $(prefix ? "retryShapeChecks" : "legacyShapeChecks");
    container.classList.toggle("primeval-palette", method === "primeval");
    const mixed=$(prefix ? "retryShapeMixed" : "shapeMixed");
    mixed.closest(".shape-check").hidden=method!=="primeval";
    if(method!=="primeval"&&mixed.checked)$(prefix ? "retryShapeTriangle" : "shapeTriangle").checked=true;
    const order = method === "primeval" ? ["Mixed", "Triangle", "Circle", "Rect"] : ["Circle", "Rect", "Triangle"];
    order.forEach((id, index) => {
      const label = $(prefix ? "retryShape" + id : "shape" + id).closest(".shape-check");
      if (container.children[index] !== label) container.insertBefore(label, container.children[index] || null);
    });
  }
  /* Experimental Turbo options (research; any combination, all off by default).
   * The worker maps each key to engine options. */
  const EXPERIMENT_KEYS=["features","featureProposals","edges","extraRounds","spillReorder","merge","gaps","measured"];
  function buildExperiments(prefix){
    const list=$(prefix?"retryExperimentalList":"experimentalList");
    list.innerHTML=EXPERIMENT_KEYS.map(key=>`<label class="check-label"><input type="checkbox" data-experiment="${key}"><span data-i18n="experimental.${key}">${t("experimental."+key)}</span></label>`).join("");
    list.addEventListener("change",()=>syncExperimentCount(prefix));
  }
  function readExperiments(prefix){
    return [...$(prefix?"retryExperimentalList":"experimentalList").querySelectorAll("input[data-experiment]:checked:not(:disabled)")].map(input=>input.dataset.experiment);
  }
  function setExperiments(prefix,keys){
    const chosen=new Set(Array.isArray(keys)?keys:[]);
    $(prefix?"retryExperimentalList":"experimentalList").querySelectorAll("input[data-experiment]").forEach(input=>{input.checked=chosen.has(input.dataset.experiment);});
    syncExperimentCount(prefix);
  }
  function syncExperimentCount(prefix){
    const badge=$(prefix?"retryExperimentalCount":"experimentalCount"),n=readExperiments(prefix).length;
    badge.textContent=String(n);badge.hidden=n===0;
  }
  buildExperiments("");buildExperiments("retry");

  function syncShapeLabels() {
    const method=$("fitMethod").value, gaussian=method==="gaussian", primeval=method==="primeval", splat=method==="splat", pixel=method==="pixel";
    if(!splat&&!pixel)orderFitShapes("", method);
    fillShapeInputs.forEach(input=>input.closest(".shape-check").classList.toggle("active",input.checked));
    $("legacyShapeChecks").hidden=gaussian||splat||pixel;
    // Pixel-perfect copies the image exactly: the image sets the count and transparency.
    $("pixelHint").hidden=!pixel;
    // Upload previews of small images keep hard pixel edges.
    $("fileThumbs").classList.toggle("pixelated",pixel);$("animationSource").classList.toggle("pixelated",pixel);
    numPrimsManual.closest(".param-item").hidden=pixel;$("presetCountRow").hidden=pixel;$("presetSpeedRow").hidden=!primeval;
    $("primevalSettings").hidden=!primeval;
    $("gaussianHint").hidden=!gaussian;
    $("splatHint").hidden=!splat;
    $("splatSettings").hidden=!splat;
    // Opacity would blend overlapping Pixel-perfect layers.
    $("outputAlphaSettings").hidden=splat||pixel;
    $("shapeHint").hidden=method!=="legacy";
    $("mixedShapeHint").hidden=!(primeval&&$("shapeMixed").checked&&$("primevalSpeed").value!=="turbo");
    $("focusSettings").hidden=!(primeval&&$("primevalSpeed").value==="turbo");
    $("contourHint").hidden=$("focusSettings").hidden;
    $("experimentalSettings").hidden=$("focusSettings").hidden;
    syncFocusButtons();
    $("gaussianSettings").hidden=!gaussian;
    $("enhancedMode").disabled=method!=="legacy";
    $("enhancedSettings").hidden=method!=="legacy";
    // Splat handles transparency on its own, like mw_splat.
    $("pngModeSettings").hidden=splat||pixel;
    syncBackgroundColor();
    $("numPrimsTitle").textContent=t("fillParams.numPrims");
    numPrimsManual.removeAttribute("max");numPrimsManual.min="1";numPrimsSlider.min="1";
  }
  /* Shared fitting parameters are remembered per method, and separately for
   * GIF/video: switching methods saves the old method's values and restores
   * the new method's (page defaults the first time; 1,000 shapes for GIF/video). */
  const METHOD_FIELDS=["numPrimsManual","imageScale","outputAlpha","enablePngMode","useBackgroundColor","backgroundColor","enhancedMode","primevalResolution","splatResolution"];
  // GIF/video fits every frame, so they start at 1,000 shapes and Detail 512.
  const ANIMATION_DEFAULTS={numPrimsManual:"1000",primevalResolution:"512",splatResolution:"512"};
  const readMethodFields=()=>{
    const values={shape:selectedFitShape()};
    for(const id of METHOD_FIELDS){const input=$(id);values[id]=input.type==="checkbox"?input.checked:input.value;}
    return values;
  };
  const METHOD_DEFAULTS=readMethodFields(),methodSettings=new Map();
  const methodKey=()=>$("fitMethod").value+(animationInputActive?":animation":"");
  let methodSettingsKey=methodKey();
  function saveMethodSettings(){methodSettings.set(methodSettingsKey,readMethodFields());}
  function loadMethodSettings(){
    methodSettingsKey=methodKey();
    const values=methodSettings.get(methodSettingsKey)||{...METHOD_DEFAULTS,...(animationInputActive?ANIMATION_DEFAULTS:{})};
    for(const id of METHOD_FIELDS){
      const input=$(id);
      if(input.type==="checkbox"){input.checked=values[id];input.dispatchEvent(new Event("change"));}
      else{input.value=values[id];input.dispatchEvent(new Event("input"));}
    }
    const shape=shapePairs.find(([,name])=>name===values.shape);
    if(shape)$("shape"+shape[0]).checked=true;
    if(countPreset){numPrimsManual.value=countPreset;numPrimsManual.dispatchEvent(new Event("input"));}
  }
  /* The preset (method) is chosen automatically once every queued input is
   * analysed: Pixel-perfect while every input needs fewer than
   * PixelPerfect.THRESHOLD controls as a Pixel-perfect copy (GIF: average per
   * frame), Splat for GIF/video or when every still is transparent flat-colour
   * art (AutoMethod), Primitives otherwise. A preset or method chosen by hand
   * is kept until the queue is emptied. */
  let methodChosen=false,presetsReady=false;
  function setFitMethod(method){saveMethodSettings();$("fitMethod").value=method;loadMethodSettings();syncShapeLabels();updateSubtitle();}
  function recommendedMethod(){
    if(pendingFiles.every(entry=>entry.pixelControls<PixelPerfect.THRESHOLD))return "pixel";
    if(pendingFiles.some(entry=>AnimationUI.isFile(entry.file)))return "splat";
    return pendingFiles.every(entry=>entry.flatArt)?"splat":"primeval";
  }
  function autoPixelMethod(){
    if(methodChosen||currentMode!=="fill"||!pendingFiles.length||pendingFiles.some(entry=>entry.pixelControls===undefined||(!AnimationUI.isFile(entry.file)&&entry.flatArt===undefined)))return;
    const method=recommendedMethod();
    if(animationInputActive)animationMethod=method;
    if(method!==$("fitMethod").value)setFitMethod(method);
  }
  /* Controls counted off the page in one persistent worker (worker-pixel.js). */
  let countWorker=null,countId=0;const countReplies=new Map();
  function countControls(message,transfer){
    if(!countWorker){
      countWorker=new Worker("js/worker-pixel.js?v=3");
      countWorker.onmessage=({data})=>{if(data.type!=="count")return;countReplies.get(data.id)?.(data.controls);countReplies.delete(data.id);};
      countWorker.onerror=()=>{for(const resolve of countReplies.values())resolve(Infinity);countReplies.clear();countWorker.terminate();countWorker=null;};
    }
    const id=++countId;
    return new Promise(resolve=>{countReplies.set(id,resolve);countWorker.postMessage({cmd:"count",id,...message},transfer);});
  }
  /* GIF/APNG frames are decoded in the worker. Video frames have no alpha; only a video
   * under the threshold in pixels is certain to need fewer controls. */
  async function animationControls(file){
    const imageType=AnimationMedia.imageType(file);
    if(imageType){const type=await AnimationMedia.decoderType(imageType),gif=await file.arrayBuffer();return type?countControls({gif,type},[gif]):Infinity;}
    const video=document.createElement("video"),url=URL.createObjectURL(file);
    try{
      video.muted=true;video.preload="metadata";video.src=url;await new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=reject;});
      const pixels=video.videoWidth*video.videoHeight;return pixels<PixelPerfect.THRESHOLD?pixels:Infinity;
    }finally{URL.revokeObjectURL(url);video.removeAttribute("src");video.load();}
  }
  $("fitMethod").addEventListener("change",()=>{
    methodChosen=true;
    saveMethodSettings();
    if(animationInputActive)animationMethod=$("fitMethod").value;
    loadMethodSettings();syncShapeLabels();updateSubtitle();
  });
  fillShapeInputs.forEach(input=>input.addEventListener("change",syncShapeLabels));
  $("primevalSpeed").addEventListener("change",syncShapeLabels);
  $("focusDetail").addEventListener("change",syncFocusButtons);
  function syncBackgroundColor(){
    const active=$("fitMethod").value==="primeval"&&!$("enablePngMode").checked;
    $("backgroundColorSettings").hidden=!active;
    $("backgroundColorRow").hidden=!active||!$("useBackgroundColor").checked;
    $("backgroundColorValue").textContent=$("backgroundColor").value.toUpperCase();
    if(presetsReady)syncPresetCards();
  }
  $("enablePngMode").addEventListener("change",syncBackgroundColor);
  $("useBackgroundColor").addEventListener("change",syncBackgroundColor);
  $("backgroundColor").addEventListener("input",syncBackgroundColor);

  /* Presets: tuned settings for Primeval, Splat and Pixel-perfect. Choosing a
   * preset applies all of its values; every other control is under Advanced
   * options, which shows "Custom" once the settings differ from the preset.
   * PNG mode follows the queue's transparency, as on upload. */
  const FIT_PRESETS={
    primeval:{numPrimsManual:"2000",imageScale:"1",outputAlpha:"100",useBackgroundColor:false,shape:"mixed",primevalResolution:"1024",focusDetail:true,aiUpscale:false,experiments:[]},
    splat:{numPrimsManual:"2000",imageScale:"1",splatIterations:"3000",splatResolution:"1024"},
    pixel:{imageScale:"1"}
  };
  function presetValues(name){
    const values={...FIT_PRESETS[name]};
    if(animationInputActive)for(const [id,value] of Object.entries(ANIMATION_DEFAULTS))if(id in values)values[id]=value;
    if(countPreset&&"numPrimsManual" in values)values.numPrimsManual=countPreset;
    return values;
  }
  const queueTransparent=()=>!pendingFiles.length||pendingFiles.some(entry=>entry.hasTransparency);
  function applyFitPreset(name){
    methodChosen=true;
    if(animationInputActive)animationMethod=name;
    setFitMethod(name);
    for(const [id,value] of Object.entries(presetValues(name))){
      if(id==="shape"){const shape=shapePairs.find(([,key])=>key===value);$("shape"+shape[0]).checked=true;continue;}
      if(id==="experiments"){setExperiments("",value);continue;}
      const input=$(id);
      if(input.type==="checkbox"){input.checked=value;input.dispatchEvent(new Event("change"));}
      else{input.value=value;input.dispatchEvent(new Event("input"));input.dispatchEvent(new Event("change"));}
    }
    if(name==="primeval")$("enablePngMode").checked=queueTransparent();
    syncShapeLabels();
  }
  function presetCustomized(){
    const method=$("fitMethod").value;
    if(!FIT_PRESETS[method])return true;
    if(method==="primeval"&&$("enablePngMode").checked!==queueTransparent())return true;
    return Object.entries(presetValues(method)).some(([id,value])=>{
      if(id==="shape")return selectedFitShape()!==value;
      if(id==="experiments")return readExperiments("").length!==value.length;
      const input=$(id);
      if(input.type==="checkbox")return input.checked!==value;
      // Numbers compare by value ("1.0" equals "1"), other fields as text.
      return input.value!==value&&(input.value===""||Number(input.value)!==Number(value));
    });
  }
  function syncPresetCards(){
    const method=$("fitMethod").value;
    document.querySelectorAll('input[name="fitPreset"]').forEach(input=>{
      input.checked=input.value===method;
      input.disabled=$("fitMethod").querySelector(`option[value="${input.value}"]`).disabled;
      const card=input.closest(".preset-card");
      card.classList.toggle("active",input.checked);
      card.querySelector(".preset-auto").hidden=!(input.checked&&!methodChosen);
    });
    document.querySelectorAll('input[name="presetCount"]').forEach(input=>{
      input.checked=Number(input.value)===Number(numPrimsManual.value);
      input.closest(".count-chip").classList.toggle("active",input.checked);
    });
    document.querySelectorAll('input[name="presetSpeed"]').forEach(input=>{
      input.checked=input.value===$("primevalSpeed").value;
      input.closest(".count-chip").classList.toggle("active",input.checked);
    });
    $("advancedCustom").hidden=!presetCustomized();
  }
  // Click (not change) so choosing the current preset again restores its values.
  document.querySelectorAll('input[name="fitPreset"]').forEach(input=>input.addEventListener("click",()=>applyFitPreset(input.value)));
  // Optimization is chosen on the preset panel and kept when the preset is applied again.
  document.querySelectorAll('input[name="presetSpeed"]').forEach(input=>input.addEventListener("click",()=>{
    $("primevalSpeed").value=input.value;$("primevalSpeed").dispatchEvent(new Event("change"));syncPresetCards();
  }));
  document.querySelectorAll('input[name="presetCount"]').forEach(input=>input.addEventListener("click",()=>{
    countPreset=input.value;numPrimsManual.value=input.value;numPrimsManual.dispatchEvent(new Event("input"));syncPresetCards();
  }));
  // Capture also sees non-bubbling events; sync again after the field's own handlers.
  for(const type of ["input","change"])$("advancedSettings").addEventListener(type,()=>{syncPresetCards();queueMicrotask(syncPresetCards);},true);
  presetsReady=true;
  syncShapeLabels();
  /* ════════════════════ outline primitive cards ════════════════════ */

  const primitiveList = $("primitiveList");

  function updatePrimitiveEmptyState() {
    const count = primitiveList.querySelectorAll(".primitive-card").length;
    $("primitiveEmpty").hidden = count > 0;
    $("primitiveCountHint").textContent = count > 0
      ? t("outline.countHint.some", { n: count })
      : t("outline.countHint.empty");
  }

  function inferPresetKey(shape, config) {
    if (config.preset_key) return config.preset_key;
    const presets = getPresetList(shape);
    const matched = presets.find((preset) => {
      if (preset.key === "custom") return false;
      return Number(preset.type_id || 0) === Number(config.type_id || 0) &&
             Number(preset.rot_z || 0) === Number(config.rot_z || 0) &&
             Number(preset.rot_y_add || 0) === Number(config.rot_y_add || 0);
    });
    return matched ? matched.key : "custom";
  }

  function fillNumberField(input, value) {
    input.value = value === undefined || value === null || value === "" ? "" : String(value);
  }

  function updatePresetOptions(card, nextPresetKey) {
    const shape = card.querySelector('[data-field="shape"]').value;
    const presetSelect = card.querySelector('[data-field="preset"]');
    const presetOptions = getPresetList(shape);
    presetSelect.innerHTML = presetOptions
      .map((preset) => `<option value="${preset.key}">${presetName(shape, preset.key)}</option>`)
      .join("");
    presetSelect.value = nextPresetKey && presetOptions.some((p) => p.key === nextPresetKey)
      ? nextPresetKey : presetOptions[0].key;
    const badge = card.querySelector(".primitive-badge");
    badge.textContent = t(shape === "rect" ? "outline.badge.rect" : "outline.badge.circle");
    badge.dataset.shape = shape;
  }

  function updatePrimitiveMeta(card) {
    const shape = card.querySelector('[data-field="shape"]').value;
    const presetKey = card.querySelector('[data-field="preset"]').value;
    const preset = getPreset(shape, presetKey);
    const meta = card.querySelector(".primitive-meta");
    if (!preset) { meta.textContent = t("outline.meta.default"); return; }
    const parts = [];
    if (preset.hintKey) parts.push(t(preset.hintKey));
    if (preset.type_id !== undefined) parts.push(t("outline.meta.id", { id: preset.type_id }));
    if (preset.size !== undefined) parts.push(t("outline.meta.size", { size: preset.size }));
    meta.textContent = parts.length ? t("outline.meta.detail", { parts: parts.join(" · ") }) : t("outline.meta.default");
  }

  function applyPreset(card, presetKey, preserveName) {
    const shape = card.querySelector('[data-field="shape"]').value;
    const preset = getPreset(shape, presetKey);
    const nameInput = card.querySelector('[data-field="name"]');
    if (!preserveName || !nameInput.value.trim()) {
      nameInput.value = presetName(shape, preset.key);
    }
    fillNumberField(card.querySelector('[data-field="image_asset_ref"]'), preset.image_asset_ref);
    fillNumberField(card.querySelector('[data-field="type_id"]'), preset.type_id);
    fillNumberField(card.querySelector('[data-field="element_type_id"]'), preset.element_type_id);
    fillNumberField(card.querySelector('[data-field="rot_z"]'), preset.rot_z);
    fillNumberField(card.querySelector('[data-field="rot_y_add"]'), preset.rot_y_add);
    updatePrimitiveMeta(card);
  }

  function createField(labelKey, field) {
    const wrap = document.createElement("label");
    wrap.className = "primitive-field";
    const title = document.createElement("span");
    title.className = "primitive-field-label";
    title.dataset.i18n = labelKey;
    title.textContent = t(labelKey);
    wrap.appendChild(title);
    wrap.appendChild(field);
    return wrap;
  }

  function createPrimitiveRow(config) {
    const initialShape = config.shape === "rect" ? "rect" : "circle";
    const card = document.createElement("article");
    card.className = "primitive-card";

    const head = document.createElement("div");
    head.className = "primitive-card-head";
    const badge = document.createElement("span");
    badge.className = "primitive-badge";
    const presetSelect = document.createElement("select");
    presetSelect.className = "form-select";
    presetSelect.dataset.field = "preset";
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn-chip primitive-remove";
    removeBtn.dataset.i18n = "outline.remove";
    removeBtn.textContent = t("outline.remove");
    head.appendChild(badge);
    head.appendChild(presetSelect);
    head.appendChild(removeBtn);

    const grid = document.createElement("div");
    grid.className = "primitive-grid";

    const shapeSelect = document.createElement("select");
    shapeSelect.className = "form-select";
    shapeSelect.dataset.field = "shape";
    shapeSelect.innerHTML =
      `<option value="circle">${t("shapes.circle")}</option><option value="rect">${t("shapes.rect")}</option>`;
    shapeSelect.value = initialShape;

    const mkInput = (field, type, placeholderKey) => {
      const input = document.createElement("input");
      input.type = type;
      input.className = "form-input";
      input.dataset.field = field;
      if (placeholderKey) {
        input.dataset.i18nPlaceholder = placeholderKey;
        input.placeholder = t(placeholderKey);
      }
      return input;
    };
    const nameInput = mkInput("name", "text", "outline.namePlaceholder");
    const assetInput = mkInput("image_asset_ref", "number");
    assetInput.placeholder = "100002";
    const typeIdInput = mkInput("type_id", "number");
    typeIdInput.placeholder = "20001285";
    const elementTypeIdInput = mkInput("element_type_id", "number", "outline.elementTypeIdPlaceholder");
    const rotZInput = mkInput("rot_z", "number");
    rotZInput.step = "1"; rotZInput.placeholder = "0";
    const rotYInput = mkInput("rot_y_add", "number");
    rotYInput.step = "1"; rotYInput.placeholder = "0";

    [
      createField("outline.field.shape", shapeSelect),
      createField("outline.field.name", nameInput),
      createField("outline.field.assetRef", assetInput),
      createField("outline.field.typeId", typeIdInput),
      createField("outline.field.elementTypeId", elementTypeIdInput),
      createField("outline.field.rotZ", rotZInput),
      createField("outline.field.rotY", rotYInput),
    ].forEach((field) => grid.appendChild(field));

    const meta = document.createElement("p");
    meta.className = "primitive-meta";

    card.appendChild(head);
    card.appendChild(grid);
    card.appendChild(meta);

    const presetKey = inferPresetKey(initialShape, config);
    updatePresetOptions(card, presetKey);
    applyPreset(card, presetKey, false);

    if (config.name) nameInput.value = config.name;
    fillNumberField(assetInput, config.image_asset_ref);
    fillNumberField(typeIdInput, config.type_id);
    fillNumberField(elementTypeIdInput, config.element_type_id);
    fillNumberField(rotZInput, config.rot_z);
    fillNumberField(rotYInput, config.rot_y_add);
    updatePrimitiveMeta(card);

    shapeSelect.addEventListener("change", () => {
      updatePresetOptions(card);
      applyPreset(card, card.querySelector('[data-field="preset"]').value, false);
    });
    presetSelect.addEventListener("change", () => applyPreset(card, presetSelect.value, false));
    removeBtn.addEventListener("click", () => { card.remove(); updatePrimitiveEmptyState(); });

    return card;
  }

  function addPrimitiveConfig(config) {
    primitiveList.appendChild(createPrimitiveRow(config || { shape: "circle" }));
    updatePrimitiveEmptyState();
  }

  function ensureOutlineDefault() {
    if (!primitiveList.querySelector(".primitive-card")) {
      addPrimitiveConfig({ shape: "circle", preset_key: "coin" });
    }
  }

  function refreshPrimitiveCardsI18n() {
    primitiveList.querySelectorAll(".primitive-card").forEach((card) => {
      const currentPreset = card.querySelector('[data-field="preset"]').value;
      const shapeSelect = card.querySelector('[data-field="shape"]');
      const currentShape = shapeSelect.value;
      shapeSelect.innerHTML =
        `<option value="circle">${t("shapes.circle")}</option><option value="rect">${t("shapes.rect")}</option>`;
      shapeSelect.value = currentShape;
      updatePresetOptions(card, currentPreset);
      updatePrimitiveMeta(card);
      I18N.apply(card);
    });
  }

  function readOutlinePrimitives() {
    return Array.from(primitiveList.querySelectorAll(".primitive-card")).map((card) => {
      const primitive = {
        shape: card.querySelector('[data-field="shape"]').value,
        color: "#ffffff",
      };
      const get = (field) => card.querySelector(`[data-field="${field}"]`).value.trim();
      const name = get("name");
      const imageAssetRef = get("image_asset_ref");
      const typeId = get("type_id");
      const elementTypeId = get("element_type_id");
      const rotZ = get("rot_z");
      const rotYAdd = get("rot_y_add");
      if (name) primitive.name = name;
      if (imageAssetRef) primitive.image_asset_ref = Number(imageAssetRef);
      if (typeId) primitive.type_id = Number(typeId);
      if (elementTypeId) primitive.element_type_id = Number(elementTypeId);
      if (rotZ) primitive.rot_z = Number(rotZ);
      if (rotYAdd) primitive.rot_y_add = Number(rotYAdd);
      return primitive;
    });
  }

  $("addCirclePrimitiveBtn").addEventListener("click", () => addPrimitiveConfig({ shape: "circle", preset_key: "coin" }));
  $("addRectPrimitiveBtn").addEventListener("click", () => addPrimitiveConfig({ shape: "rect", preset_key: "wood_box" }));

  /* ════════════════════ file staging (multi-select) ════════════════════ */

  const dropZone = $("dropZone");
  const fileInput = $("fileInput");

  /* Focus detail applies to Primeval Turbo; manual areas are per image. */
  function focusApplies() {
    return $("fitMethod").value==="primeval"&&$("primevalSpeed").value==="turbo"&&$("focusDetail").checked;
  }
  function focusState(focus) {
    const n = focus.areas.length;
    if (focus.enabled === false) return t("focus.stateOff");
    if (focus.automatic) return n ? t("focus.stateAutoPlus", { n }) : t("focus.stateAuto");
    return n ? t("focus.stateManual", { n }) : t("focus.stateNone");
  }
  function syncFocusButtons() {
    const visible=focusApplies(),thumbs=$("fileThumbs");
    document.querySelectorAll("#fileThumbs .file-thumb-focus").forEach(button=>{button.hidden=!visible;});
    thumbs.classList.toggle("focusable",visible&&pendingFiles.length>0);
    $("focusThumbHint").hidden=!(visible&&pendingFiles.length>0);
  }

  /* Adaptive columns for the preview grid: one large preview for a single
   * image, then progressively denser grids. */
  function thumbColumns(count) {
    if (count <= 1) return 1;
    if (count <= 4) return 2;
    if (count <= 9) return 3;
    return 4;
  }

  function updateUploadReady() {
    const sourceFile=pendingFiles.find(entry=>AnimationUI.isFile(entry.file))?.file??null;
    const animated=!!sourceFile;
    // Entering GIF/video selects the last animation method (Splat at first);
    // leaving it (e.g. after Start clears the list) keeps the chosen method.
    if(animated!==animationInputActive){saveMethodSettings();if(animated)$("fitMethod").value=animationMethod;animationInputActive=animated;loadMethodSettings();}
    animationSource.update(sourceFile);$("animationSettings").hidden=!animated;
    const onlyAnimation=pendingFiles.length>0&&pendingFiles.every(entry=>AnimationUI.isFile(entry.file));
    if(animated&&currentMode!=="fill")setMode("fill");
    if(animated&&!ANIMATION_METHODS.includes($("fitMethod").value)){saveMethodSettings();$("fitMethod").value=animationMethod="splat";loadMethodSettings();}
    for(const option of $("fitMethod").options)option.disabled=animated&&!ANIMATION_METHODS.includes(option.value);
    syncShapeLabels();
    $("fillShapeSection").closest("section").hidden=false;
    for(const id of ["fillShapeSection","fillParams"])$(id).hidden=currentMode!=="fill";
    for(const id of ["primitiveListSection","outlineParams"])$(id).hidden=onlyAnimation||currentMode!=="outline";
    const ready = $("uploadReady");
    const thumbs = $("fileThumbs");
    if (!pendingFiles.length) {
      thumbs.innerHTML = "";
      thumbs.removeAttribute("data-count");
      $("focusThumbHint").hidden = true;
      ready.hidden = true;
      dropZone.classList.remove("ready");
      $("uploadWarning").hidden = true;
      return;
    }

    // Incremental update: keep existing thumbnail nodes (object URLs stable) so
    // batch additions only append and re-flow — no full layout refresh.
    const existing = thumbs.children.length;
    for (let i = existing - 1; i >= pendingFiles.length; i--) {
      thumbs.children[i].remove();
    }
    const showFocus = focusApplies();
    pendingFiles.forEach((entry, i) => {
      let item = thumbs.children[i];
      if (!item) {
        item = document.createElement("div");
        item.className = "file-thumb";
        item.innerHTML = '<img alt=""><button type="button" class="file-thumb-btn file-thumb-focus">' +
          '<span aria-hidden="true">\u25ce</span><span class="file-thumb-label"><span class="file-thumb-prefix"></span>' +
          '<span class="file-thumb-state"></span></span></button>' +
          '<button type="button" class="file-thumb-btn file-thumb-remove">\u00d7</button>';
        thumbs.appendChild(item);
      }
      item.dataset.index = String(i);
      const img = item.querySelector("img");
      if (!img.src || !img.src.endsWith(entry.url)) img.src = entry.url;
      img.alt = entry.file.name;
      img.title = showFocus ? t("focus.mark") + ": " + entry.file.name : entry.file.name;
      // A labelled pill, so the control and the image's focus state are visible at once.
      const state = focusState(entry.focus);
      const focusButton = item.querySelector(".file-thumb-focus");
      focusButton.hidden = !showFocus;
      focusButton.querySelector(".file-thumb-prefix").textContent = t("focus.chip") + ": ";
      focusButton.querySelector(".file-thumb-state").textContent = state;
      focusButton.title = t("focus.mark") + ": " + state;
      focusButton.setAttribute("aria-label", t("focus.mark") + ": " + state + ", " + entry.file.name);
      const removeButton = item.querySelector(".file-thumb-remove");
      removeButton.title = t("upload.remove");
      removeButton.setAttribute("aria-label", t("upload.remove") + ": " + entry.file.name);
    });
    thumbs.dataset.count = String(pendingFiles.length);
    thumbs.style.setProperty("--thumb-cols", String(thumbColumns(pendingFiles.length)));
    syncFocusButtons();

    ready.hidden = false;
    ready.textContent = t("upload.selected", { n: pendingFiles.length });
    dropZone.classList.add("ready");
    $("uploadWarning").hidden = !pendingFiles.some((entry) => !AnimationUI.isFile(entry.file) && entry.file.size > 3 * 1024 * 1024);
  }

  function addFiles(files) {
    for (const file of files) {
      if (!file || (!file.type.startsWith("image/")&&!AnimationUI.isFile(file))) continue;
      const entry = { file, url: AnimationUI.isFile(file)&&!AnimationMedia.imageType(file)?AnimationUI.poster:URL.createObjectURL(file), focus: { enabled: true, automatic: true, areas: [] } };
      pendingFiles.push(entry);
      // PNGs join at once and are sniffed by content: an animated one (APNG)
      // becomes an animation input. Start waits for pending sniffs.
      if(AnimationMedia.maybePng(file))entry.sniffing=AnimationMedia.sniff(file).then(sniffed=>{
        delete entry.sniffing;entry.file=sniffed;if(!pendingFiles.includes(entry))return;
        if(AnimationUI.isFile(sniffed)!==AnimationUI.isFile(file))updateUploadReady();
        analyzeEntry(entry);
      });
      else analyzeEntry(entry);
    }
    updateUploadReady();
  }

  /* Pixel-perfect control count (and transparency for stills) of an input. */
  function analyzeEntry(entry) {
    const file = entry.file;
    if(AnimationUI.isFile(file)){
      animationControls(file).catch(()=>Infinity).then(count=>{entry.pixelControls=count;if(pendingFiles.includes(entry))autoPixelMethod();});
      return;
    }
    AutoMethod.measureFile(file).then(AutoMethod.prefersSplat,()=>false).then(flatArt=>{entry.flatArt=flatArt;if(pendingFiles.includes(entry))autoPixelMethod();});
    decodeToRGBA(file).then(decoded => {
      entry.hasTransparency = hasTransparentPixels(decoded.data.data);
      if (!pendingFiles.includes(entry)) return;
      const { width, height, data } = decoded.data, rgba = data.slice().buffer;
      countControls({ rgba, width, height }, [rgba]).then(count => { entry.pixelControls = count; if (pendingFiles.includes(entry)) autoPixelMethod(); });
      $("enablePngMode").checked = pendingFiles.some(item => item.hasTransparency);
      syncBackgroundColor();
    }).catch(() => {}); // The queue reports decoding failures.
  }

  function hasTransparentPixels(rgba) {
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] < 255) return true;
    }
    return false;
  }

  function removePendingFile(entry) {
    const index = pendingFiles.indexOf(entry);
    if (index < 0) return;
    pendingFiles.splice(index, 1);
    URL.revokeObjectURL(entry.url);
    if (pendingFiles.length) {
      $("enablePngMode").checked = pendingFiles.some(item => item.hasTransparency);
      syncBackgroundColor();
    } else methodChosen = false;
    updateUploadReady();
    autoPixelMethod();
  }

  // Thumbnail buttons act on their image and never open the file picker.
  // Clicking an image (or its Focus pill) opens its focus editor when Focus detail applies.
  $("fileThumbs").addEventListener("click", (event) => {
    const button = event.target.closest(".file-thumb-btn");
    const image = !button && focusApplies() && event.target.closest(".file-thumb img");
    if (!button && !image) return;
    event.stopPropagation();
    const entry = pendingFiles[Number(event.target.closest(".file-thumb").dataset.index)];
    if (!entry) return;
    if (button && button.classList.contains("file-thumb-remove")) removePendingFile(entry);
    else openFocusEditor(entry);
  });
  I18N.onChange(() => updateUploadReady());

  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("keydown", (event) => {
    if (event.target !== dropZone) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length) acceptInputs(Array.from(fileInput.files));
    fileInput.value = "";
  });
  dropZone.addEventListener("dragover", (event) => { event.preventDefault(); dropZone.classList.add("drag-over"); });
  dropZone.addEventListener("dragleave", (event) => { event.preventDefault(); dropZone.classList.remove("drag-over"); });
  let importQueue=Promise.resolve(),dragDepth=0;
  const inputOverlay=$('inputDropOverlay');
  const editable=target=>target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
  function dismissInputDialogs(){for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();if(!focusEditor.hidden)closeFocusEditor(false);}
  function acceptInputs(files,text=null){
    const structured=[],images=[],errors=[];
    for(const file of files.filter(Boolean)){
      const extension=file.name.split('.').pop().toLowerCase();
      const format=['json','css','svg'].includes(extension)?extension:({'application/json':'json','text/css':'css','image/svg+xml':'svg'}[file.type]);
      if(format)structured.push({file,format});
      else if(AnimationUI.isFile(file)||file.type.startsWith('image/')||/^(a?png|jpe?g|webp|gif|bmp|avif)$/.test(extension)){
        const mime={png:'image/png',apng:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',bmp:'image/bmp',avif:'image/avif',mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska',ogv:'video/ogg',ts:'video/mp2t'}[extension];
        images.push(file.type.startsWith('image/')||file.type.startsWith('video/')?file:new File([file],file.name,{type:mime}));
      }else errors.push(t('import.failed',{name:file.name,error:t('import.unsupported')}));
    }
    if(images.length){dismissInputDialogs();addFiles(images);setView('upload');}
    if(text)structured.push({text,format:FinishedImport.detect(text),name:'clipboard'});
    importQueue=importQueue.then(async()=>{
      let last=null;
      for(const item of structured){
        const name=item.file?.name || `clipboard.${item.format}`;
        try{
          const result=FinishedImport.parse(item.text ?? await item.file.text(),item.format);
          const blob=await FinishedImport.render(result),file=new File([blob],derivedBaseName(name)+'.png',{type:'image/png'});
          const config={...captureConfig(file),...result.config,mode:result.mode,fit_method:result.config.fit_method||'primeval',num_primitives:result.config.num_primitives??Math.max(1,result.elements.length)};
          // Imported geometry has no fitting checkpoint/native quality reference.
          delete result.config.quality;delete config.quality;
          const job=createJob(file,URL.createObjectURL(blob),config);
          job.name=name;job.baseName=derivedBaseName(name);job.result=result;job.status='done';job.progress=job.progressTotal=1;
          job.importOrigin=result.importOrigin;delete result.importOrigin;
          jobs.push(job);last=job;
        }catch(error){const key=error.message?.startsWith('import.')||error.message==='animation.limit'?error.message:'import.render';errors.push(t('import.failed',{name,error:t(key)}));}
      }
      if(last){dismissInputDialogs();renderJobs();showResult(last);}
      if(errors.length)alert(errors.join('\n'));
    }).catch(error=>alert(t('import.failed',{name:'',error:t('import.render')})));
  }
  function fileDrag(event){return [...(event.dataTransfer?.types||[])].includes('Files');}
  function clearDrop(){dragDepth=0;inputOverlay.hidden=true;dropZone.classList.remove('drag-over');$('classicDropZone').classList.remove('drag-over');}
  document.addEventListener('dragenter',event=>{if(fileDrag(event)){dragDepth++;inputOverlay.hidden=false;}});
  document.addEventListener('dragover',event=>{if(fileDrag(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';inputOverlay.hidden=!!event.target.closest?.('#classicDropZone');}else if([...(event.dataTransfer?.types||[])].includes('text/plain')&&!editable(event.target))event.preventDefault();});
  document.addEventListener('dragleave',()=>{if(--dragDepth<=0)clearDrop();});
  window.addEventListener('blur',clearDrop);
  window.addEventListener('dragend',clearDrop);
  document.addEventListener('keydown',event=>{if(event.key==='Escape')clearDrop();});
  document.addEventListener('drop',event=>{
    clearDrop();if(event.defaultPrevented)return; // Dedicated GIA conversion drop owns its files.
    const files=Array.from(event.dataTransfer?.files||[]),text=event.dataTransfer?.getData('text/plain')||'';
    if(files.length){event.preventDefault();acceptInputs(files);}
    else if(!editable(event.target)&&FinishedImport.detect(text)){event.preventDefault();acceptInputs([],text);}
  });
  document.addEventListener('paste',event=>{
    if(event.defaultPrevented)return;
    const data=event.clipboardData;if(!data)return;
    const files=Array.from(data.files||[]),text=data.getData('text/plain');
    if(files.length){event.preventDefault();acceptInputs(files);}
    else if(!editable(event.target)&&FinishedImport.detect(text)){event.preventDefault();acceptInputs([],text);}
  });

  /* ════════════════════ focus editor ════════════════════ */

  let focusEntry = null, focusDraft = null, focusReturn = null, focusPreview = null;
  const focusEditor = $("focusEditor"), focusStage = $("focusStage"), focusAreasLayer = $("focusAreas");

  function renderFocusAreas() {
    focusAreasLayer.innerHTML = "";
    focusDraft.areas.forEach((area, index) => {
      const box = document.createElement("div");
      box.className = "focus-area";
      box.style.left = area[0] * 100 + "%";
      box.style.top = area[1] * 100 + "%";
      box.style.width = (area[2] - area[0]) * 100 + "%";
      box.style.height = (area[3] - area[1]) * 100 + "%";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "\u00d7";
      remove.title = t("focus.removeArea");
      remove.setAttribute("aria-label", t("focus.removeArea"));
      remove.addEventListener("pointerdown", (event) => event.stopPropagation());
      remove.addEventListener("click", () => { focusDraft.areas.splice(index, 1); renderFocusAreas(); });
      box.appendChild(remove);
      focusAreasLayer.appendChild(box);
    });
    drawFocusShade();
    updateFocusStatus();
  }

  // Automatic focus preview: parts the model ranks low are dimmed.
  // Drawn areas are shown undimmed too: they count as focus on top of the automatic map.
  function drawFocusShade() {
    const map = focusPreview && focusPreview.map, canvas = $("focusShade");
    canvas.width = map ? map.width : 1;
    canvas.height = map ? map.height : 1;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!map) return;
    const combined = Focus.combine(map, focusDraft ? focusDraft.areas : [], map.width, map.height);
    const image = ctx.createImageData(map.width, map.height);
    for (let i = 0; i < combined.values.length; i++) image.data[i * 4 + 3] = Math.round(160 * (1 - combined.values[i]));
    ctx.putImageData(image, 0, 0);
  }

  function focusMode() {
    return $("focusModeOff").checked ? "off" : $("focusModeManual").checked ? "manual" : "auto";
  }

  // Everything below the mode choice follows it: instruction, preview, legend and status.
  function updateFocusStatus() {
    if (!focusDraft) return;
    const mode = focusMode(), state = focusPreview && focusPreview.state, count = focusDraft.areas.length;
    const autoShown = mode === "auto" && state === "ready";
    $("focusInstruction").textContent = mode === "auto" ? t("focus.drawAuto") : mode === "manual" ? t("focus.drawManual") : "";
    focusStage.classList.toggle("off", mode === "off");
    $("focusShade").hidden = !autoShown;
    $("focusLegendAuto").hidden = !autoShown;
    $("focusLegendMine").hidden = mode === "off" || !count;
    $("focusLegend").hidden = $("focusLegendAuto").hidden && $("focusLegendMine").hidden;
    $("focusLegendAutoText").textContent = t("focus.legend");
    $("focusLegendMineText").textContent = t("focus.legendMine", { n: count });
    let text = "";
    if (mode === "auto") {
      text = state === "loading" ? t("batch.phase.focus") + "\u2026" : state === "flat" ? t("focus.flat") :
        state === "failed" ? t("focus.unavailable") : "";
    } else if (mode === "manual") {
      text = count ? "" : t("focus.needArea");
    } else {
      text = t("focus.offStatus");
    }
    $("focusStatus").textContent = text;
    $("focusClear").disabled = !count;
    $("focusClear").textContent = t("focus.clear") + (count ? " (" + count + ")" : "");
  }

  async function loadFocusPreview(entry) {
    const preview = { state: "loading" };
    focusPreview = preview;
    drawFocusShade();
    updateFocusStatus();
    let map = null;
    try {
      const decoded = await decodeToRGBA(entry.file);
      // Cached per image, so the fit reuses this analysis.
      map = await Focus.analyze(entry.file, decoded.data.data, decoded.width, decoded.height, { cancelled: false, abort: null });
      preview.map = map;
      preview.state = map ? "ready" : "flat";
    } catch (_error) {
      preview.state = "failed";
    }
    if (focusPreview !== preview) return;
    drawFocusShade();
    updateFocusStatus();
  }

  function openFocusEditor(entry) {
    focusEntry = entry;
    focusDraft = { areas: entry.focus.areas.map(area => area.slice()) };
    focusReturn = document.activeElement;
    $("focusImage").src = entry.url;
    $("focusImage").alt = entry.file.name;
    $(entry.focus.enabled === false ? "focusModeOff" : entry.focus.automatic ? "focusModeAuto" : "focusModeManual").checked = true;
    renderFocusAreas();
    focusEditor.hidden = false;
    loadFocusPreview(entry);
    $("focusDone").focus();
  }

  function closeFocusEditor(save) {
    if (save && focusEntry) {
      // Off keeps the drawn areas and the last choice, so switching back restores them.
      const mode = focusMode();
      focusEntry.focus = { enabled: mode !== "off", automatic: mode === "off" ? focusEntry.focus.automatic : mode === "auto", areas: focusDraft.areas };
    }
    focusEditor.hidden = true;
    focusEntry = null;
    focusPreview = null;
    updateUploadReady();
    if (focusReturn && focusReturn.isConnected) focusReturn.focus();
  }

  // Drag on the image to add an area; coordinates are fractions of the image.
  let focusDrag = null;
  function focusPoint(event) {
    const rect = $("focusImage").getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
            Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))];
  }
  focusStage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || focusMode() === "off") return;
    focusDrag = { start: focusPoint(event), box: document.createElement("div") };
    focusDrag.box.className = "focus-area";
    focusAreasLayer.appendChild(focusDrag.box);
    focusStage.setPointerCapture(event.pointerId);
  });
  focusStage.addEventListener("pointermove", (event) => {
    if (!focusDrag) return;
    const [x, y] = focusPoint(event), [sx, sy] = focusDrag.start;
    Object.assign(focusDrag.box.style, {
      left: Math.min(x, sx) * 100 + "%", top: Math.min(y, sy) * 100 + "%",
      width: Math.abs(x - sx) * 100 + "%", height: Math.abs(y - sy) * 100 + "%",
    });
  });
  function finishFocusDrag(event, keep) {
    if (!focusDrag) return;
    const [x, y] = focusPoint(event), [sx, sy] = focusDrag.start;
    focusDrag = null;
    if (keep && Math.abs(x - sx) > 0.01 && Math.abs(y - sy) > 0.01) {
      focusDraft.areas.push([Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)]);
    }
    renderFocusAreas();
  }
  focusStage.addEventListener("pointerup", (event) => finishFocusDrag(event, true));
  focusStage.addEventListener("pointercancel", (event) => finishFocusDrag(event, false));
  $("focusClear").addEventListener("click", () => { focusDraft.areas = []; renderFocusAreas(); });
  document.querySelectorAll('input[name="focusMode"]').forEach(input => input.addEventListener("change", updateFocusStatus));
  I18N.onChange(() => { if (!focusEditor.hidden) renderFocusAreas(); });
  $("focusDone").addEventListener("click", () => closeFocusEditor(true));
  focusEditor.addEventListener("click", (event) => { if (event.target === focusEditor) closeFocusEditor(false); });
  focusEditor.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); closeFocusEditor(false); }
    if (event.key === "Tab") {
      // Keep keyboard focus inside the dialog.
      const items = Array.from(focusEditor.querySelectorAll("button, input")).filter(item => !item.disabled);
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  /* ════════════════════ config capture ════════════════════ */

  function readOriginConfig() {
    const type = document.querySelector('input[name="originType"]:checked').value;
    return {
      type,
      x: type === "custom" ? $("originCustomX").value : "",
      y: type === "custom" ? $("originCustomY").value : "",
    };
  }

  function captureConfig(file, entry) {
    const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
    const cfg = {
      mode: currentMode,
      source_filename: file.name,
      source_ext: ext,
      origin: readOriginConfig(),
    };
    if (currentMode === "fill") {
      const method=$("fitMethod").value;
      const shape=selectedFitShape();
      cfg.num_primitives=Number(numPrimsManual.value);
      cfg.fit_method=method;
      cfg.mask_threshold=127;cfg.detail_scale=1;
      cfg.image_scale=Number($("imageScale").value);
      cfg.output_alpha=Number($("outputAlpha").value)/100;
      cfg.enable_png_mode=$("enablePngMode").checked;
      if(method==="primeval"&&!cfg.enable_png_mode&&$("useBackgroundColor").checked){cfg.background_color=$("backgroundColor").value;}
      if(method==="legacy" && $("enhancedMode").checked){
        cfg.guided_sampling=true;cfg.search_n=150;cfg.search_age=100;cfg.search_m=4;
      }
      cfg.allowed_shapes=method==="gaussian"?["blurred_circle"]:method==="splat"?["splat"]:method==="pixel"?["rect"]:[shape];
      if(method==="pixel")cfg.output_alpha=1;
      if(method==="splat"){
        cfg.output_alpha=1;
        cfg.splat_iterations=Math.max(1,Math.round(Number($("splatIterations").value)||3000));
        cfg.splat_resolution=Math.max(32,Math.round(Number($("splatResolution").value)||512));
        cfg.splat_seed=0;
      }
      if(method==="primeval"){
        cfg.primeval_turbo=$("primevalSpeed").value==="turbo";
        cfg.primeval_contour_smoothing=cfg.primeval_turbo?1:0;
        cfg.primeval_speed=cfg.primeval_turbo?"fast":$("primevalSpeed").value;
        cfg.primeval_resolution=Number($("primevalResolution").value)||512;
        cfg.primeval_seed=42;
        cfg.ai_upscale=$("aiUpscale").checked;
        const focus=entry&&entry.focus||{enabled:true,automatic:true,areas:[]};
        cfg.focus={enabled:cfg.primeval_turbo&&$("focusDetail").checked&&focus.enabled!==false,automatic:focus.automatic,areas:focus.areas.map(area=>area.slice())};
        cfg.primeval_experiments=cfg.primeval_turbo?readExperiments(""):[];
      }
      if(method==="gaussian"){
        cfg.gaussian_algorithm=$("gaussianAlgorithm").value;
        cfg.gaussian_iterations=Math.max(1,Math.round(Number($("gaussianIterations").value)||600));
        cfg.gaussian_resolution=Number($("gaussianResolution").value)||512;
      }
      cfg.primitives=cfg.allowed_shapes.map(shape=>({shape,color:"#ffffff"}));
    } else {
      cfg.primitive_size = Number($("olPrimSize").value);
      cfg.spacing = Number($("olSpacing").value);
      cfg.precision = Number($("olPrecision").value);
      const primitives = readOutlinePrimitives();
      const shapes = [];
      for (const p of primitives) {
        if ((p.shape === "circle" || p.shape === "rect") && !shapes.includes(p.shape)) shapes.push(p.shape);
      }
      cfg.allowed_shapes = shapes.length ? shapes : ["circle"];
      if (primitives.length) cfg.primitives = primitives;
    }
    if(AnimationUI.isFile(file))Object.assign(cfg,AnimationUI.settings());
    return cfg;
  }

  /* ════════════════════ job queue ════════════════════ */

  // One worker per job; leave a core for the UI. Higher cap benefits
  // many-core machines on batch imports (per-job output is unaffected).
  const MAX_CONCURRENT = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, 8));
  const jobs = [];
  let jobCounter = 0;
  let shownJob = null;

  function derivedBaseName(fileName) {
    return (fileName || "").replace(/\.[^.]+$/, "").trim() || "shaper_result";
  }

  function createJob(file, url, cfg) {
    jobCounter++;
    return {
      id: "job" + jobCounter,
      file,
      thumbUrl: url,
      name: file.name,
      baseName: derivedBaseName(file.name),
      config: cfg,
      status: "queued",      // queued | processing | done | error | cancelled
      progress: 0,
      progressTotal: 1,
      error: null,
      result: null,
      worker: null,
      assets: null,          // {baseCanvas, maskCanvas, previewCanvas}
      origin: null,
    };
  }

  /*
   * decodeToRGBA — decode an uploaded image to raw RGBA, matching the Python
   * original's cv2.imdecode(..., IMREAD_UNCHANGED): no EXIF rotation, no alpha
   * premultiplication, exact codec output.
   *
   * PNG:  handed to PNGDecode (js/png-decode.js), which is byte-exact vs cv2 for
   *       all 8-bit PNGs. We sniff the 8-byte signature rather than trusting MIME.
   * JPEG/WebP/other: browser decode via createImageBitmap, with EXIF
   *       orientation, alpha premultiplication and colour-space conversion all
   *       disabled so pixels are not corrupted.
   *
   *       The createImageBitmap `imageOrientation:"none"` option is NOT honoured
   *       by every engine (verified: Chromium 148 applies EXIF orientation
   *       regardless of the option). So for JPEG we additionally neutralise the
   *       EXIF Orientation tag in the raw bytes (set it to 1) before decoding —
   *       an engine-independent guarantee that matches cv2.imdecode, which never
   *       applies orientation. JPEG has no alpha, so the premultiply round-trip
   *       through the canvas is a no-op. WebP with semi-transparent alpha can
   *       still lose ~1 LSB of RGB precision on the canvas round-trip
   *       (see tests/parity/decode/README.md).
   */
  async function decodeToRGBA(file) {
    if(file.type.startsWith('video/')||/\.(mp4|m4v|mov|webm|mkv|ogv|ts)$/i.test(file.name)){
      const video=document.createElement('video'),url=URL.createObjectURL(file);
      try{
        video.preload='auto';video.muted=true;
        await new Promise((resolve,reject)=>{video.onloadeddata=resolve;video.onerror=()=>reject(Error('Video decode failed'));video.src=url;});
        const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0);return {data:ctx.getImageData(0,0,canvas.width,canvas.height),width:canvas.width,height:canvas.height};
      }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);

    if (typeof PNGDecode !== "undefined" && PNGDecode.isPNG(bytes)) {
      const png = await PNGDecode.decode(bytes);
      const data = new ImageData(png.rgba, png.width, png.height);
      return { data, width: png.width, height: png.height };
    }

    // Rewrite a JPEG's EXIF Orientation tag to 1 so no engine rotates it.
    function neutralizeJpegOrientation(src) {
      if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return null; // not JPEG
      const b = src.slice();
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      let p = 2;
      while (p + 4 <= b.length) {
        if (b[p] !== 0xff) break;
        const marker = b[p + 1];
        if (marker === 0xd9 || marker === 0xda) break; // EOI / start of scan
        const len = dv.getUint16(p + 2);
        const segStart = p + 4;
        const segEnd = p + 2 + len;
        if (marker === 0xe1 && segEnd <= b.length &&
            b[segStart] === 0x45 && b[segStart + 1] === 0x78 && b[segStart + 2] === 0x69 &&
            b[segStart + 3] === 0x66 && b[segStart + 4] === 0 && b[segStart + 5] === 0) {
          const tiff = segStart + 6;
          const le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
          const rd16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
          const rd32 = (o) => (le
            ? b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] * 16777216)
            : (b[o] * 16777216) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
          const wr16 = (o, v) => {
            if (le) { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; }
            else { b[o] = (v >> 8) & 0xff; b[o + 1] = v & 0xff; }
          };
          const ifd0 = tiff + rd32(tiff + 4);
          const n = rd16(ifd0);
          for (let i = 0; i < n && ifd0 + 2 + i * 12 + 12 <= b.length; i++) {
            const e = ifd0 + 2 + i * 12;
            if (rd16(e) === 0x0112) wr16(e + 8, 1); // Orientation SHORT -> 1
          }
          return b;
        }
        p = segEnd;
      }
      return b; // JPEG with no EXIF: nothing to change, decode as-is
    }

    let source = file;
    const fixed = neutralizeJpegOrientation(bytes);
    if (fixed) source = new Blob([fixed], { type: "image/jpeg" });

    let bitmap;
    try {
      bitmap = await createImageBitmap(source, {
        imageOrientation: "none",
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
    } catch (_e) {
      // Older engines that reject the options bag: fall back to plain decode.
      bitmap = await createImageBitmap(source);
    }
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    bitmap.close();
    return { data, width: canvas.width, height: canvas.height };
  }

  function runningCount() {
    return jobs.filter((job) => job.status === "processing").length;
  }

  function pumpQueue() {
    while (runningCount() < MAX_CONCURRENT) {
      const next = jobs.find((job) => job.status === "queued");
      if (!next) break;
      startJob(next);
    }
    renderJobs();
  }

  /* Worker pool: reuse workers across jobs (spawn + script parse costs paid
   * once per pool slot; module-level constant caches inside the workers stay
   * warm). Workers are stateless per message, so per-job output is
   * unaffected. A cancelled job's worker is terminated, not pooled. */
  const workerPool = new Map(); // workerFile -> Worker[]

  function acquireWorker(workerFile) {
    const pool = workerPool.get(workerFile);
    if (pool && pool.length) return pool.pop();
    return new Worker(workerFile);
  }

  function releaseWorker(workerFile, worker) {
    worker.onmessage = null;
    worker.onerror = null;
    // Release the model's WASM heap after each neural job.

    let pool = workerPool.get(workerFile);
    if (!pool) { pool = []; workerPool.set(workerFile, pool); }
    pool.push(worker);
  }

  async function startJob(job) {
    job.status = "processing";
    job.startedAt=performance.now();
    // One monotonic progress range for the whole job (js/job-progress.js).
    job.tracker=JobProgress.create(AnimationUI.isFile(job.file)?{...job.config,animation:true}:job.config,{},job.startedAt);job.progressView=null;
    if(job.config.fit_method==='primeval'||job.config.fit_method==='splat'){
      const slots=Math.max(1,Math.min(MAX_CONCURRENT,runningCount()+jobs.filter(j=>j.status==='queued').length));
      const threads=Math.max(1,Math.min(16,Math.floor((navigator.hardwareConcurrency||1)/slots)));
      if(job.config.fit_method==='primeval')job.config.primeval_threads=threads;else job.config.splat_threads=threads;
    }
    renderJobs();
    if(AnimationUI.isFile(job.file)){startAnimationJob(job);return;}
    let decoded;
    try {
      decoded = await decodeToRGBA(job.file);
    } catch (error) {
      job.status = "error";
      job.error = t("error.decode");
      pumpQueue();
      return;
    }
    if (job.status !== "processing") return; // cancelled during decode
    // Decide per image, including mixed opaque/transparent upload batches.
    job.config.enable_png_mode = hasTransparentPixels(decoded.data.data);

    // Focus detail: automatic map (cached per image) plus marked areas.
    let importance = null;
    const focus = job.config.focus;
    delete job.config.focus_result;
    const focusRuns=job.config.fit_method==="primeval"&&job.config.primeval_turbo&&focus&&focus.enabled&&focus.automatic&&!Focus.cached(job.file);
    job.tracker.replan({width:decoded.width,height:decoded.height,focus:!!focusRuns},performance.now());
    if (job.config.fit_method === "primeval" && job.config.primeval_turbo && focus && focus.enabled) {
      job.phase = "focus";
      job.tracker.enter("focus",performance.now());
      renderJobs();
      let automatic = null, status = focus.automatic ? "used" : "off";
      if (focus.automatic) {
        const token = { cancelled: false, abort: null };
        job.focusToken = token;
        try {
          automatic = await Focus.analyze(job.file, decoded.data.data, decoded.width, decoded.height, token);
          if (!automatic) status = "flat";
        } catch (error) {
          if (error.message === Focus.CANCELLED || job.status !== "processing") return;
          status = "failed";
        } finally {
          job.focusToken = null;
        }
        if (job.status !== "processing") return;
      }
      const areas = focus.areas || [];
      importance = Focus.combine(automatic, areas, decoded.width, decoded.height);
      job.config.focus_result = {
        automatic: status, areas: areas.length, applied: !!importance,
        model: focus.automatic ? Focus.MODEL : null, strength: Focus.STRENGTH, additive: Focus.ADDITIVE,
      };
      job.phase = "";
    }

    let workerFile = job.config.mode === "outline" ? "js/worker-outline.js?v=structure-priority-7" :
      job.config.fit_method === "primeval" ? "js/worker-primeval.js?v=progress-1" :
      job.config.fit_method === "splat" ? "js/worker-splat.js?v=9" :
      job.config.fit_method === "pixel" ? "js/worker-pixel.js?v=3" :
      job.config.fit_method === "compression" ? "js/worker-compress.js?v=3" :
      (job.config.allowed_shapes || []).includes("blurred_circle") ?
        "js/worker-gaussian.js?v=structure-priority-7" : "js/worker-fill.js?v=structure-priority-7";
    // Separate pooled instances by thread budget: a reused WASM pool cannot resize.
    if(job.config.fit_method==='primeval')workerFile+='&poolThreads='+job.config.primeval_threads;
    const worker = acquireWorker(workerFile);
    job.worker = worker;

    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.jobId !== job.id || job.status!=="processing") return;
      if (msg.type === "progress") {
        const wasReady=canPauseJob(job),now=performance.now();
        if(msg.phase==="upscale"){if(msg.upscaleTotal)job.tracker.set("upscale",msg.upscaleStep/msg.upscaleTotal,now);else job.tracker.enter("upscale",now);}
        else if(msg.phase==="init")job.tracker.enter("start",now);
        else job.tracker.fit(msg,now);
        if(job.config.fit_method==='primeval')job.partialDrawing=ProgressResult.update(job.partialDrawing,msg);
        if(msg.checkpoint)job.checkpoint=msg.checkpoint;
        if(!msg.previewOnly)job.progress = msg.step;
        if(!msg.previewOnly)job.progressTotal = msg.total;
        updateGenerationPreview(job,msg);
        if(msg.refinementTotal){job.refinementStep=msg.refinementStep;job.refinementTotal=msg.refinementTotal;}else if(msg.shapeSvg){job.refinementTotal=0;}
        const phase=msg.phase || "";
        if(job.phase!==phase||wasReady!==canPauseJob(job)){job.phase=phase;renderJobs();}
        scheduleProgressFlush();
      } else if (msg.type === "done") {
        job.result = msg.result;
        job.partialDrawing=null;job.checkpoint=null;
        updateGenerationPreview(job,{});
        if(msg.result.primeval_png){job.primevalOriginalElements=JSON.stringify(msg.result.elements);job.primevalEdited=false;}
        job.status = "done";
        job.progress = job.progressTotal;
        job.tracker.finish(performance.now());
        saveHistory(job);
        releaseWorker(workerFile, worker);
        job.worker = null;
        pumpQueue();
      } else if (msg.type === "error") {
        job.status = "error";
        job.error = msg.message==="COMPRESSION_EXACT_BUDGET" ? t("compression.exactBudget") :
          msg.message==="AI_UPSCALE_LIMIT" ? t("upscale.limit") :
          msg.message==="PRIMEVAL_MEMORY_LIMIT" ? t("fitting.memoryLimit") : msg.message;
        worker.terminate(); // unknown worker state — do not pool
        job.worker = null;
        pumpQueue();
      }
    };
    worker.onerror = (event) => {
      if(job.status!=="processing")return;
      job.status = "error";
      job.error = event.message || t("error.workerFailed");
      worker.terminate();
      job.worker = null;
      pumpQueue();
    };

    const buffer = decoded.data.data.buffer;
    job.tracker.enter("start",performance.now());
    worker.postMessage({
      cmd: "process",
      jobId: job.id,
      rgba: buffer,
      width: decoded.width,
      height: decoded.height,
      config: job.config,
      importance,
    }, importance ? [buffer, importance.values.buffer] : [buffer]);
  }

  function startAnimationJob(job){
    if(!jobs.some(j=>j.id===selectedPreviewJobId&&j.status==='processing'))selectedPreviewJobId=job.id;
    const worker=new Worker('js/worker-animation.js?v=progress-1');job.worker=worker;
    worker.onmessage=({data})=>{
      if(job.status!=="processing")return;
      if(data.type.startsWith('animation-frame')){animationGeneration.handle(job,data);scheduleProgressFlush();}
      else if(data.type==='progress'){
        job.progress=data.step;job.progressTotal=data.total;
        // Frames done so far, as one range; the frame count may only be known late.
        if(data.total>0){if(job.tracker.info.frames!==data.total)job.tracker.replan({frames:data.total},performance.now());job.animationFraction=Math.max(job.animationFraction||0,Math.min(1,data.step/data.total));job.tracker.fit({step:job.animationFraction,total:1},performance.now());}
        scheduleProgressFlush();scheduleGenerationPreview();
      }
      else if(data.type==='done'){
        job.result=data.result;job.config={...job.config,...data.result.config};job.status='done';job.progress=job.progressTotal;job.tracker.finish(performance.now());
        job.posterBlob=new Blob([data.poster],{type:'image/png'});job.previewUrl=URL.createObjectURL(job.posterBlob);if(!AnimationMedia.imageType(job.file))job.thumbUrl=job.previewUrl;
        worker.terminate();job.worker=null;animationGeneration.finish(job);updateGenerationPreview(job,{});saveHistory(job);pumpQueue();
      }else if(data.type==='error'){console.error('Animation fitting failed',data.detail);job.status='error';job.error=t(data.message);worker.terminate();job.worker=null;pumpQueue();}
    };
    worker.onerror=()=>{if(job.status==='processing'){job.status='error';job.error=t('animation.codec');worker.terminate();job.worker=null;pumpQueue();}};
    worker.postMessage({cmd:'process',file:job.file,config:job.config,livePreview:true});
  }

  function cancelJob(job) {
    if (job.status === "queued") {
      job.status = "cancelled";
    } else if (job.status === "processing") {
      if (job.focusToken) { job.focusToken.cancelled = true; if (job.focusToken.abort) job.focusToken.abort(); }
      if (job.worker) { job.worker.terminate(); job.worker = null; }
      job.partialDrawing=null;job.checkpoint=null;
      job.status = "cancelled";
    }
    pumpQueue();
  }

  function canPauseJob(job){
    return job?.status==='processing'&&!!(job.partialDrawing?.shapes.length||job.checkpoint?.elements?.length);
  }
  async function pauseJob(job){
    if(!canPauseJob(job))return;
    // Terminate immediately; a stalled synchronous fitter cannot service messages.
    // The last completed vector checkpoint is retained on the main thread.
    job.status='pausing';
    if(job.worker){job.worker.onmessage=null;job.worker.onerror=null;job.worker.terminate();job.worker=null;}
    pumpQueue();
    try{
      const decoded=await decodeToRGBA(job.file);
      if(!jobs.includes(job))return;
      const result=job.partialDrawing
        ?ProgressResult.primeval(job.partialDrawing,job.config,decoded.width,decoded.height)
        :structuredClone(job.checkpoint);
      result.image_rgba=decoded.data.data.buffer;
      result.config={...result.config,partial:true,paused:true,partial_reason:'user-paused',
        requested_num_primitives:job.config.num_primitives,
        completed_primitives:result.elements.filter(e=>!e.is_background).length};
      result.elapsed_seconds=Math.round((performance.now()-job.startedAt)/10)/100;
      job.result=result;job.status='paused';job.assets=null;
      job.partialDrawing=null;job.checkpoint=null;
      if(result.primeval_drawing)job.primevalOriginalElements=JSON.stringify(result.elements);
      updateGenerationPreview(job,{});
      renderJobs();showResult(job);saveHistory(job);
    }catch(error){job.status='error';job.error=error.message||t('error.decode');renderJobs();}
  }
  $('btnPausePreview').addEventListener('click',()=>pauseJob(jobs.find(j=>j.id===selectedPreviewJobId)));

  $("btnSubmit").addEventListener("click", () => {
    if (!pendingFiles.length) {
      alert(t("submit.noFiles"));
      return;
    }
    // A PNG may still be resolving to an APNG; start once its type is known.
    const sniffing=pendingFiles.filter(entry=>entry.sniffing);
    if(sniffing.length){Promise.all(sniffing.map(entry=>entry.sniffing)).then(()=>$("btnSubmit").click());return;}
    if(pendingFiles.some(entry=>AnimationUI.isFile(entry.file)))updateUploadReady();
    if(pendingFiles.some(entry=>AnimationUI.isFile(entry.file))){const fps=Number($("animationFps").value);if(!Number.isSafeInteger(fps)||fps<0)$("animationFps").setCustomValidity(t('animation.fpsInvalid'));if(!$("animationFps").reportValidity())return;}
    if(currentMode==="fill"&&!validControlCount(numPrimsManual))return;
    if(currentMode==="fill"&&$("fitMethod").value==="primeval"&&!$("primevalResolution").reportValidity())return;
    if(currentMode==="fill"&&$("fitMethod").value==="splat"&&!($("splatIterations").reportValidity()&&$("splatResolution").reportValidity()))return;
    for (const entry of pendingFiles) {
      jobs.push(createJob(entry.file, entry.url, captureConfig(entry.file, entry)));
    }
    pendingFiles = [];methodChosen=false;
    updateUploadReady();
    pumpQueue();
  });

  $("btnCancelAll").addEventListener("click", () => {
    if (!confirm(t("confirm.cancelAll"))) return;
    jobs.forEach((job) => {
      if (job.status === "queued" || job.status === "processing") cancelJob(job);
    });
    renderJobs();
  });

  $("btnClearDone").addEventListener("click", () => {
    for (let i = jobs.length - 1; i >= 0; i--) {
      if (["done", "paused", "error", "cancelled"].includes(jobs[i].status)) jobs.splice(i, 1);
    }
    renderJobs();
  });

  /* ════════════════════ job list rendering ════════════════════ */

  function statusLabel(status) { return t("batch.status." + status); }

  /* Progress DOM updates: cached element refs (renderJobs fills the map)
   * and one rAF-batched flush per frame regardless of how many worker
   * messages arrive — no per-message querySelector/layout work. */
  const progressFillEls = new Map(); // jobId -> element
  const progressTextEls = new Map(); // jobId -> "42% · 3 min left"
  let progressFlushQueued = false;

  /* Whole-job fraction (never decreasing) and remaining time; read once per flush. */
  function readJobProgress(job,now){
    if(job.status!=="processing"||!job.tracker)return job.progressView;
    return job.progressView=job.tracker.read(now);
  }
  function jobFraction(job){return ["done","paused","error"].includes(job.status)?1:["processing","pausing"].includes(job.status)?job.progressView?.fraction||0:0;}
  function progressText(job){
    const view=job.progressView;if(!view)return job.status==="processing"?"0%":"";
    const pct=Math.floor(100*view.fraction)+"%";
    return view.remaining==null?pct:pct+" · "+t("progress.left",{time:JobProgress.duration(view.remaining,I18N.lang)});
  }
  function jobStatusText(job){
    return job.status === "done" && job.result?.config?.quality?.classification === "quality-regression" ? t("compression.failed") :
      job.status === "processing" && ["native","lossless","partition","fit","refine"].includes(job.phase) ? t("compression.phase."+job.phase) :
      job.status==="processing"&&job.phase==="model" ? t("batch.phase.model") :
      job.status==="processing"&&job.phase==="focus" ? t("batch.phase.focus") :
      job.status==="processing"&&job.phase==="upscale" ? t("upscale.phase") :
      job.status==="processing"&&job.tracker?.current()==="finish" ? t("progress.finishing") : statusLabel(job.status);
  }

  function flushProgress() {
    progressFlushQueued = false;
    const now=performance.now();
    for (const job of jobs) {
      if (job.status !== "processing") continue;
      const view=readJobProgress(job,now);
      const fill = progressFillEls.get(job.id);
      if (fill&&view) fill.style.width = (100*view.fraction).toFixed(1) + "%";
      const text=progressTextEls.get(job.id),value=progressText(job);
      if(text&&text.textContent!==value)text.textContent=value;
      if(job.statusElement&&!job.generationFrames){const label=jobStatusText(job);if(job.statusElement.textContent!==label)job.statusElement.textContent=label;}
    }
    for(const job of jobs)if(job.status==='processing'&&job.generationFrames&&job.statusElement){const state=animationGeneration.view(job);if(state)job.statusElement.textContent=t('animation.frameProgress',{frame:state.sourceFrame,total:state.totalSource});}
    renderGenerationStatus();
    renderOverall();
  }
  // Time-based advance between worker messages (Focus, export, long frames).
  setInterval(()=>{if(jobs.some(job=>job.status==="processing"))scheduleProgressFlush();},250);

  function scheduleProgressFlush() {
    if (progressFlushQueued) return;
    progressFlushQueued = true;
    if (document.hidden) { flushProgress(); return; }
    requestAnimationFrame(flushProgress);
  }

  function renderOverall() {
    const active = jobs.filter((job) => job.status !== "cancelled");
    const doneCount = jobs.filter((job) => ["done","paused"].includes(job.status)).length;
    const hasWork = jobs.some((job) => job.status === "queued" || job.status === "processing");
    $("overallProgress").hidden = !jobs.length;
    $("btnCancelAll").hidden = !hasWork;
    $("btnClearDone").hidden = !jobs.some((job) => ["done", "paused", "error", "cancelled"].includes(job.status));
    const hasFinished=jobs.some(job=>["done","paused"].includes(job.status)&&job.result);
    $("btnDownloadAll").hidden = !hasFinished;
    $("batchLuaTemplateField").hidden = !hasFinished;
    const finishedAnimations=jobs.filter(job=>["done","paused"].includes(job.status)&&job.result?.animation);
    $("batchAnimationCompactField").hidden=!finishedAnimations.some(job=>!isPixelConfig(job.result.config));
    $("batchAnimationLoadSpeedField").hidden=!finishedAnimations.some(job=>isPixelConfig(job.result.config));
    $("batchLuaBudgetNote").hidden = !jobs.some(job=>["done","paused"].includes(job.status)&&job.result&&!compressionLuaFits(job.result));
    if (!jobs.length) return;
    // Each job's own continuous fraction; failed jobs have no work left.
    let totalProgress = 0;
    for (const job of active) totalProgress += jobFraction(job);
    const pct = active.length ? 100 * totalProgress / active.length : 0;
    $("overallFill").style.width = pct.toFixed(1) + "%";
    $("overallLabel").textContent = t("batch.jobCount", { done: doneCount, total: active.length || jobs.length });
  }

  let selectedPreviewJobId=null,previewFramePending=false;
  const animationGeneration=AnimationGenerationUI.create({getJob:()=>jobs.find(j=>j.id===selectedPreviewJobId),update:(state,data)=>updateGenerationPreview(state,data),refresh:()=>scheduleGenerationPreview()});
  function renderGenerationPreview(){
    const job=jobs.find(j=>j.id===selectedPreviewJobId)||jobs.find(j=>j.status==='processing')||jobs[0];
    selectedPreviewJobId=job?.id||null;
    $('generationStatus').closest('section').hidden=!job;
    $('previewJobName').textContent=job?.name||'';
    $('generationStatus').closest('section').classList.toggle('pixelated',isPixelConfig(job?.config));
    $('btnPausePreview').hidden=job?.status!=='processing';
    $('btnPausePreview').disabled=!canPauseJob(job);
    const display=animationGeneration.view(job)||job;animationGeneration.render(job);
    const vector=$('generationVector'),img=$('generationPreview');
    vector.hidden=!display?.previewVector;img.hidden=!!display?.previewVector||!display?.previewUrl;
    if(display?.previewVector&&vector.firstChild!==display.previewVector)vector.replaceChildren(display.previewVector);
    if(display?.previewUrl&&img.src!==display.previewUrl)img.src=display.previewUrl;
    renderGenerationStatus(job);
    document.querySelectorAll('#jobList .job-card').forEach(card=>card.classList.toggle('preview-selected',card.dataset.jobId===selectedPreviewJobId));
  }
  /* Status line and bar under the preview: phase name, then the whole job's progress. */
  function renderGenerationStatus(job=jobs.find(j=>j.id===selectedPreviewJobId)){
    const status=$('generationStatus'),bar=$('refinementProgress');
    if(!job){status.textContent='';bar.hidden=true;return;}
    const processing=job.status==='processing',display=animationGeneration.view(job)||job;
    const refining=processing&&display?.refinementTotal>0&&!display.completed&&job.tracker?.current()!=='finish';
    const label=animationGeneration.status(job)||(refining?t('compression.phase.refine'):jobStatusText(job));
    const text=processing?label+' · '+progressText(job):label;
    if(status.textContent!==text)status.textContent=text;
    bar.hidden=!processing;bar.max=1000;bar.value=Math.round(1000*jobFraction(job));
  }
  function scheduleGenerationPreview(){if(previewFramePending)return;previewFramePending=true;requestAnimationFrame(()=>{previewFramePending=false;renderGenerationPreview();});}
  function nativeProgressNode(node,width,height,config){
    const number=(name,fallback=0)=>Number(node.getAttribute(name)??fallback);
    const hex=node.getAttribute('fill');
    if(!/^#[0-9a-f]{6}$/i.test(hex))return null;
    const color=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
    color.push(Math.round(number('fill-opacity',1)*255));
    let shape;
    if(node.localName==='ellipse'){
      const angle=Number((node.getAttribute('transform')||'').match(/rotate\(\s*([-\d.e]+)/)?.[1]||0);
      shape={kind:'ellipse',geometry:[number('cx'),number('cy'),number('rx'),number('ry'),angle],color};
    }else if(node.localName==='polygon'){
      shape={kind:'polygon',geometry:(node.getAttribute('points')||'').trim().split(/[\s,]+/).map(Number),color};
    }else if(node.localName==='rect'){
      shape={kind:'rectangle',geometry:[number('x'),number('y'),number('width'),number('height')],color};
    }else return null;
    const elements=PrimevalResult.drawingToElements({width,height,background:[0,0,0,0],shapes:[shape]},width,height,config).elements;
    const svg=PrimevalResult.elementsToSvg(elements,width,height,{...config,output_has_transparency:true});
    return new DOMParser().parseFromString(svg,'image/svg+xml').documentElement.firstElementChild;
  }
  function updateGenerationPreview(job,msg){
    if(job.result?.primeval_drawing){
      const {width,height}=job.result.image_size;
      const svg=PrimevalResult.elementsToSvg(job.result.elements,width,height,job.result.config);
      job.previewVector=new DOMParser().parseFromString(svg,'image/svg+xml').documentElement;
      job.previewUrl=null;
    }else if(msg.previewSvg&&msg.directSvg){job.previewVector=new DOMParser().parseFromString(msg.previewSvg,'image/svg+xml').documentElement;job.previewUrl=null;
    }else if(msg.previewSvg){
      const root=new DOMParser().parseFromString(msg.previewSvg,'image/svg+xml').documentElement;
      if(root.localName==='svg'){
        job.previewWidth=Number(root.getAttribute('width'));job.previewHeight=Number(root.getAttribute('height'));
        const nodes=Array.from(root.children);root.replaceChildren();job.previewLayers=[];
        for(const node of nodes){
          const background=node.localName==='rect'&&!node.hasAttribute('x')&&!node.hasAttribute('transform');
          const native=nativeProgressNode(node,job.previewWidth,job.previewHeight,job.config);
          if(native){root.append(native);if(!background)job.previewLayers.push(native);}
        }
        job.previewVector=root;
      }
    }else if(msg.shapeSvg&&Number.isInteger(msg.previewIndex)&&job.previewVector){
      const root=new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg">'+msg.shapeSvg+'</svg>','image/svg+xml').documentElement;
      const node=root.firstElementChild;
      if(node){const native=nativeProgressNode(node,job.previewWidth,job.previewHeight,job.config),old=job.previewLayers[msg.previewIndex];if(native){if(old)old.replaceWith(native);else job.previewVector.append(native);job.previewLayers[msg.previewIndex]=native;}}
    }else if(msg.previewRGBA){job.previewVector=null;job.previewUrl=rgbaToCanvas(msg.previewRGBA,msg.previewWidth,msg.previewHeight).toDataURL();}
    else if(job.result?.preview_rgba){job.previewVector=null;job.previewUrl=rgbaToCanvas(job.result.preview_rgba,job.result.image_size.width,job.result.image_size.height).toDataURL();}
    for(const shape of msg.previewShapes||[])updateGenerationPreview(job,shape);
    scheduleGenerationPreview();
  }
  function renderJobs() {
    renderGenerationPreview();
    const list = $("jobList");
    $("batchEmpty").hidden = jobs.length > 0;
    list.innerHTML = "";
    progressFillEls.clear();progressTextEls.clear();
    for (const job of jobs) {
      const card = document.createElement("div");
      card.className = "job-card";
      card.dataset.jobId=job.id;card.tabIndex=0;card.classList.toggle('preview-selected',job.id===selectedPreviewJobId);
      const choosePreview=()=>{selectedPreviewJobId=job.id;renderGenerationPreview();};
      card.addEventListener('click',event=>{if(!event.target.closest('button,a,input'))choosePreview();});
      card.addEventListener('keydown',event=>{if(event.target===card&&(event.key==='Enter'||event.key===' ')){event.preventDefault();choosePreview();}});

      const thumb = document.createElement("img");
      thumb.className = "job-thumb";
      thumb.classList.toggle("pixelated", isPixelConfig(job.config));
      thumb.src = job.thumbUrl;
      thumb.alt = "";
      card.appendChild(thumb);

      const body = document.createElement("div");
      body.className = "job-body";

      const name = document.createElement("div");
      name.className = "job-name";
      name.textContent = job.name;
      name.title = job.name;
      body.appendChild(name);

      const statusRow = document.createElement("div");
      statusRow.className = "job-status-row";
      const status = document.createElement("span");
      status.className = "job-status " + job.status;
      status.classList.toggle("quality-failed",job.result?.config?.quality?.classification === "quality-regression");
      status.textContent = jobStatusText(job);
      job.statusElement=status;statusRow.appendChild(status);
      if(job.status==="processing"){
        const text=document.createElement("span");text.className="job-progress-text";
        text.textContent=progressText(job);progressTextEls.set(job.id,text);statusRow.appendChild(text);
      }
      if (["done","paused"].includes(job.status) && job.result) {
        const info = document.createElement("span");
        info.textContent = t("batch.elements", { n: job.result.elements_count }) +
          " · " + t("batch.elapsed", { s: job.result.elapsed_seconds });
        statusRow.appendChild(info);
      }
      body.appendChild(statusRow);

      if (job.status === "processing" || job.status === "queued") {
        const progress = document.createElement("div");
        progress.className = "job-progress";
        const track = document.createElement("div");
        track.className = "progress-track";
        const fill = document.createElement("div");
        fill.className = "progress-fill";
        fill.dataset.jobProgress = job.id;
        progressFillEls.set(job.id, fill);
        fill.style.width = (100*jobFraction(job)).toFixed(1) + "%";
        track.appendChild(fill);
        progress.appendChild(track);
        body.appendChild(progress);
      }

      if (job.status === "error" && job.error) {
        const err = document.createElement("div");
        err.className = "job-error";
        err.textContent = job.error;
        body.appendChild(err);
      }

      const actions = document.createElement("div");
      actions.className = "job-actions";
      if (["done","paused"].includes(job.status)) {
        const view = document.createElement("button");
        view.className = "btn-text";
        view.textContent = t("batch.viewResult");
        view.addEventListener("click", () => showResult(job));
        actions.appendChild(view);
      }
      if (job.status === "queued" || job.status === "processing") {
        if(job.status==='processing'){
          const pause=document.createElement('button');pause.className='btn-text';pause.textContent=t('batch.pauseSave');
          pause.title=t('batch.pauseSaveHint');pause.disabled=!canPauseJob(job);pause.dataset.pauseJob=job.id;
          pause.addEventListener('click',()=>pauseJob(job));actions.appendChild(pause);
        }
        const cancel = document.createElement("button");
        cancel.className = "btn-text danger";
        cancel.textContent = t("batch.cancel");
        cancel.addEventListener("click", () => { cancelJob(job); renderJobs(); });
        actions.appendChild(cancel);
      }
      if (["done", "paused", "error", "cancelled"].includes(job.status)) {
        const remove = document.createElement("button");
        remove.className = "btn-text";
        remove.textContent = t("batch.remove");
        remove.addEventListener("click", () => {
          const index = jobs.indexOf(job);
          if (index >= 0) jobs.splice(index, 1);
          renderJobs();
        });
        actions.appendChild(remove);
      }
      body.appendChild(actions);
      card.appendChild(body);
      list.appendChild(card);
    }
    renderOverall();
  }

  /* ════════════════════ pixel-buffer → canvas helpers ════════════════════ */

  function rgbaToCanvas(buffer, width, height) {
    if (!buffer) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const imageData = new ImageData(new Uint8ClampedArray(buffer), width, height);
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  }

  function grayToCanvas(buffer, width, height) {
    if (!buffer) return null;
    const gray = new Uint8Array(buffer);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const v = gray[i];
      rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
    }
    return rgbaToCanvas(rgba.buffer, width, height);
  }

  function ensureJobAssets(job) {
    if (job.assets) return job.assets;
    const { width, height } = job.result.image_size;
    job.assets = {
      base: rgbaToCanvas(job.result.image_rgba, width, height),
      mask: grayToCanvas(job.result.mask_gray, width, height),
      preview: job.result.preview_rgba ? rgbaToCanvas(job.result.preview_rgba, width, height) : null,
      native: job.result.native_rgba ? rgbaToCanvas(job.result.native_rgba, width, height) : null,
      difference: job.result.difference_rgba ? rgbaToCanvas(job.result.difference_rgba, width, height) : null,
    };
    return job.assets;
  }

  /* ════════════════════ result view (port of web/app.js) ════════════════════ */

  const canvas = $("mainCanvas");
  const screenCtx = canvas.getContext("2d");
  let ctx = screenCtx; // drawing target: swapped temporarily for PNG export
  const animationPreview=AnimationUI.create({getState:()=>R,draw:()=>renderCanvas()});
  let R = null; // active render context {job, data, ppu, origin, scale, hovered, selected, outputHasTransparency}

  /* ── zoom/pan view state ──
   * Each job keeps its own view {zoom, panX, panY} so switching between
   * results preserves the inspection state until Reset view. Transform in
   * CSS pixels: total scale s = fit * zoom; image is centered plus pan. */
  const MIN_ZOOM = 0.2, MAX_ZOOM = 40;

  function currentView() {
    if (!R.job.view) R.job.view = { zoom: 1, panX: 0, panY: 0 };
    return R.job.view;
  }

  function computeFit() {
    const wrap = $("canvasWrap");
    const data = R.data;
    const fit = Math.min(
      1,
      (wrap.clientWidth - 32) / data.image_size.width,
      (wrap.clientHeight - 32) / data.image_size.height
    );
    return Number.isFinite(fit) && fit > 0 ? fit : 1;
  }

  function viewTransform() {
    const wrap = $("canvasWrap");
    const view = currentView();
    const fit = computeFit();
    const s = fit * view.zoom;
    return {
      s,
      fit,
      offX: (wrap.clientWidth - R.data.image_size.width * s) / 2 + view.panX,
      offY: (wrap.clientHeight - R.data.image_size.height * s) / 2 + view.panY,
    };
  }

  function zoomAt(cssX, cssY, factor) {
    const view = currentView();
    const before = viewTransform();
    const newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
    if (newZoom === view.zoom) return;
    // keep the image point under the cursor fixed
    const imgX = (cssX - before.offX) / before.s;
    const imgY = (cssY - before.offY) / before.s;
    view.zoom = newZoom;
    const after = viewTransform(); // pan unchanged; recompute centering
    view.panX += cssX - (after.offX + imgX * after.s);
    view.panY += cssY - (after.offY + imgY * after.s);
    scheduleRender();
  }

  function resetView() {
    if (!R) return;
    R.job.view = { zoom: 1, panX: 0, panY: 0 };
    scheduleRender();
  }

  let renderQueued = false;
  function scheduleRender() {
    if (document.hidden) { renderCanvas(); return; } // rAF is suspended in background tabs
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderCanvas();
    });
  }

  /* screen-space checkerboard pattern (drawn under the image bounds so
   * transparency reads correctly at any zoom without scaling the checkers) */
  let checkerPattern = null;
  function getCheckerPattern() {
    if (checkerPattern) return checkerPattern;
    const pc = document.createElement("canvas");
    pc.width = 20; pc.height = 20;
    const pctx = pc.getContext("2d");
    pctx.fillStyle = "#ffffff";
    pctx.fillRect(0, 0, 20, 20);
    pctx.fillStyle = "#e8e8ee";
    pctx.fillRect(0, 0, 10, 10);
    pctx.fillRect(10, 10, 10, 10);
    checkerPattern = screenCtx.createPattern(pc, "repeat");
    return checkerPattern;
  }

  function normalizeType(type) {
    if (type === "circle") return "ellipse";
    if (type === "rect") return "rectangle";
    return type;
  }

  // Splat results (also when reopened from their JSON) export only JSON and Lua.
  function isSplatData(data) {
    return !!data && !data.animation && (data.config?.engine === "splat-browser" || data.config?.fit_method === "splat");
  }
  // Pixel-perfect bitmaps are scaled with hard pixel edges, never smoothed.
  const isPixelConfig = (config) => config?.fit_method === "pixel" || config?.engine === "pixel-browser";

  function shapeDisplayName(type) {
    const normalized = normalizeType(type);
    if (normalized === "ellipse") return t("result.shape.ellipse");
    if (normalized === "rectangle") return t("result.shape.rectangle");
    if (normalized === "triangle") return t("result.shape.triangle");
    if (normalized === "splat") return t("splat.shape");
    return normalized || t("result.shape.unknown");
  }

  function isBackgroundElement(element) { return Boolean(element && element.is_background); }

  function visibleElements(data) {
    return data.elements.filter((el) => !isBackgroundElement(el));
  }

  function renderOrderedElements(data) {
    const background = [], foreground = [];
    data.elements.forEach((el) => (isBackgroundElement(el) ? background : foreground).push(el));
    return background.concat(foreground);
  }

  function displayElementIndex(data, index) {
    let displayIndex = -1;
    for (let i = 0; i <= index; i++) {
      if (!isBackgroundElement(data.elements[i])) displayIndex++;
    }
    return Math.max(displayIndex, 0);
  }

  function cssColor(color, alphaOverride) {
    if (typeof color === "string") {
      const value = color.trim();
      if (/^#([a-f0-9]{3}|[a-f0-9]{6})$/i.test(value)) {
        let hex = value.slice(1);
        if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        return `rgba(${r},${g},${b},${alphaOverride})`;
      }
      return value;
    }
    if (Array.isArray(color)) {
      const alpha = color.length >= 4 ? color[3] / 255 : alphaOverride;
      return `rgba(${color[0]},${color[1]},${color[2]},${alpha})`;
    }
    return `rgba(255, 204, 0, ${alphaOverride})`;
  }

  function cssSolidColor(color) {
    if (Array.isArray(color)) return `rgb(${color[0]},${color[1]},${color[2]})`;
    if (typeof color === "string") return color.trim() || "#ffcc00";
    return "#ffcc00";
  }

  function imagePointToElementCenter(element) {
    return { x: element.center.x * R.ppu, y: -element.center.y * R.ppu };
  }

  function elementRotationRad(element) {
    const rot = element.rotation && typeof element.rotation === "object" ? Number(element.rotation.z || 0) : Number(element.rotation || 0);
    return -rot * Math.PI / 180;
  }

  function elementRotationZ(element) {
    return element.rotation && typeof element.rotation === "object" ? Number(element.rotation.z || 0) : Number(element.rotation || 0);
  }

  function drawElementPath(element) {
    const type = normalizeType(element.type);
    if (type === "ellipse") {
      const rx = (element.size.rx || (element.size.width || 0) / 2) * R.ppu;
      const ry = (element.size.ry || (element.size.height || 0) / 2) * R.ppu;
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      return;
    }
    if (type === "triangle") {
      const width = (element.size.width || 0) * R.ppu;
      const triHeight = (element.size.height || 0) * R.ppu || (width * Math.sqrt(3) / 2);
      const shift=element.triangle_pivot==="box"?triHeight/6:0;
      ctx.moveTo(0, -2 * triHeight / 3+shift);
      ctx.lineTo(-width / 2, triHeight / 3+shift);
      ctx.lineTo(width / 2, triHeight / 3+shift);
      ctx.closePath();
      return;
    }
    // Splats are stretched by their own X/Y scale on top of their size.
    const sx = type === "splat" ? Number(element.scale?.x ?? 1) : 1, sy = type === "splat" ? Number(element.scale?.y ?? 1) : 1;
    const width = (element.size.width || 0) * R.ppu * sx;
    const height = (element.size.height || 0) * R.ppu * sy;
    ctx.rect(-width / 2, -height / 2, width, height);
  }

  /* Splat results are drawn from one cached raster (see splat-preview.js) that
   * is rebuilt only when the shapes change, so panning and zooming stay fast
   * with thousands of splats. */
  const splatRaster = { job: null, signature: null, canvas: null };
  function currentSplatRaster(data) {
    const signature = SplatPreview.signature(data.elements);
    if (splatRaster.job !== R.job || splatRaster.signature !== signature || !splatRaster.canvas) {
      splatRaster.canvas = SplatPreview.draw(data.elements, data.image_size.width, data.image_size.height, R.ppu, splatRaster.job === R.job ? splatRaster.canvas : null);
      splatRaster.job = R.job;
      splatRaster.signature = signature;
    }
    return splatRaster.canvas;
  }

  // True while drawScene renders the clean "Fitted result" thumbnail.
  let thumbTimer = 0, thumbRendering = false;

  function drawElement(element, index) {
    const center = imagePointToElementCenter(element);
    const selected = !thumbRendering && !isBackgroundElement(element) && (R.selectedSet.has(index) || index === R.selected);
    const highlighted = !thumbRendering && !isBackgroundElement(element) && !selected && index === R.hovered;
    const rawAlpha = Number(element.alpha);
    const fillAlpha = Number.isFinite(rawAlpha) ? Math.max(0, rawAlpha) : 0.5;

    ctx.save();
    ctx.beginPath();
    // Exact pixel copies snap to device pixels so zooming shows no seams between rects.
    if (isPixelConfig(R.data.config) && normalizeType(element.type) === "rectangle" && !elementRotationRad(element)) {
      const width = (element.size.width || 0) * R.ppu, height = (element.size.height || 0) * R.ppu;
      PrimevalResult.snapRect(ctx, center.x - width / 2, center.y - height / 2, width, height);
    } else {
      ctx.translate(center.x, center.y);
      ctx.rotate(elementRotationRad(element));
      drawElementPath(element);
    }

    if (thumbRendering || $("showFill").checked) {
      if (selected) ctx.fillStyle = "rgba(37, 99, 235, 0.42)";
      else if (highlighted) ctx.fillStyle = "rgba(59, 130, 246, 0.28)";
      else ctx.fillStyle = cssColor(element.color, fillAlpha);
      if (Gaussian.isGaussian(element) && !selected && !highlighted) Gaussian.draw(ctx, element, R.ppu);
      else if (element.type === "splat" && !selected && !highlighted) { /* painted by the cached splat raster */ }
      else ctx.fill();
    }
    if (!thumbRendering && $("showBorder").checked) {
      if (selected) { ctx.strokeStyle = "#1d4ed8"; ctx.lineWidth = 2 / R.scale; }
      else if (highlighted) { ctx.strokeStyle = "#3b82f6"; ctx.lineWidth = 1.5 / R.scale; }
      else { ctx.strokeStyle = cssColor(element.color, 0.95); ctx.lineWidth = 1 / R.scale; }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawOriginCross() {
    if (thumbRendering || !$("showOrigin").checked) return;
    const arm = 12 / R.scale;
    ctx.save();
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 1.5 / R.scale;
    ctx.beginPath();
    ctx.moveTo(R.origin.x - arm, R.origin.y);
    ctx.lineTo(R.origin.x + arm, R.origin.y);
    ctx.moveTo(R.origin.x, R.origin.y - arm);
    ctx.lineTo(R.origin.x, R.origin.y + arm);
    ctx.stroke();
    ctx.fillStyle = "#ef4444";
    ctx.font = `${11 / R.scale}px sans-serif`;
    ctx.fillText(t("result.canvas.originLabel"), R.origin.x + arm + 3, R.origin.y - 3);
    ctx.restore();
  }

  /* Draws the scene (image, mask, elements, origin) into `targetCtx` with
   * total scale `sTotal` (image px → target px) and offsets in target px.
   * Elements are vectors, so they stay crisp at any zoom. Used by both the
   * interactive viewport and the PNG export. */
  function drawScene(targetCtx, sTotal, offX, offY) {
    const data = R.data;
    const imageWidth = data.image_size.width;
    const imageHeight = data.image_size.height;
    const prevCtx = ctx;
    const prevScale = R.scale;
    ctx = targetCtx;
    R.scale = sTotal; // stroke widths in the draw helpers divide by this

    ctx.setTransform(sTotal, 0, 0, sTotal, offX, offY);
    // "Crop to image": preview-only clip — the exported PNG canvas is
    // image-sized either way, so exports are unaffected by the toggle.
    const cropEl = $("cropToImage");
    const crop = cropEl ? cropEl.checked : true;
    if (crop) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, imageWidth, imageHeight);
      ctx.clip();
    }
    if (!R.outputHasTransparency) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, imageWidth, imageHeight);
    }

    const assets = ensureJobAssets(R.job);
    // The Original view swaps the on-screen canvas only; exports always draw the fitted shapes.
    const original = targetCtx === screenCtx && R.view === "original";
    ctx.save();
    ctx.imageSmoothingEnabled = !isPixelConfig(data.config);
    if ((original || (!thumbRendering && $("showImage").checked)) && assets.base) ctx.drawImage(assets.base, 0, 0, imageWidth, imageHeight);
    ctx.restore();
    if (!original && !thumbRendering && $("showMask").checked && assets.mask) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.drawImage(assets.mask, 0, 0, imageWidth, imageHeight);
      ctx.restore();
    }

    // Client mask preview: the Client .gia clips every child to the
    // masking container's rect, so clip the same way here. Element draw
    // order already matches the Client hierarchy (renderOrderedElements is
    // painter order, and an earlier Client sibling renders first), so with
    // this clip the preview composites exactly like the exported file.
    const clientMaskEl = $("showClientMask");
    const clientMask = !original && !thumbRendering && clientMaskEl && clientMaskEl.checked ? currentClientMaskRect() : null;
    if (clientMask) {
      ctx.save();
      ctx.beginPath();
      if (clientMask.shapeType === 2) {
        ctx.ellipse(clientMask.cx, clientMask.cy, clientMask.width / 2, clientMask.height / 2, 0, 0, Math.PI * 2);
      } else {
        ctx.rect(
          clientMask.cx - clientMask.width / 2,
          clientMask.cy - clientMask.height / 2,
          clientMask.width,
          clientMask.height
        );
      }
      ctx.clip();
    }
    // Shapes are always drawn as vectors at the current zoom, never as a resized bitmap.
    if (!original && data.animation) {
      // Draw the current Primeval frame using the same renderer as still images.
      if (thumbRendering || $("showFill").checked) AnimationUI.paint(R, ctx);
    } else if (!original && isSplatData(data)) {
      if (thumbRendering || $("showFill").checked) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(currentSplatRaster(data), 0, 0, imageWidth, imageHeight);
        ctx.restore();
      }
      // Only outlines are drawn as vectors. Border on strokes every splat as
      // one path (a single draw call, so thousands stay smooth); hovered and
      // selected splats are then drawn on top as usual.
      if (!thumbRendering) {
        if ($("showBorder").checked) {
          ctx.save();
          ctx.beginPath();
          for (const element of data.elements) {
            if (isBackgroundElement(element) || element.type !== "splat") continue;
            const c = imagePointToElementCenter(element), a = elementRotationRad(element), cos = Math.cos(a), sin = Math.sin(a);
            const w = (element.size.width || 0) * R.ppu * Number(element.scale?.x ?? 1) / 2;
            const h = (element.size.height || 0) * R.ppu * Number(element.scale?.y ?? 1) / 2;
            ctx.moveTo(c.x - w * cos + h * sin, c.y - w * sin - h * cos);
            ctx.lineTo(c.x + w * cos + h * sin, c.y + w * sin - h * cos);
            ctx.lineTo(c.x + w * cos - h * sin, c.y + w * sin + h * cos);
            ctx.lineTo(c.x - w * cos - h * sin, c.y - w * sin + h * cos);
            ctx.closePath();
          }
          ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
          ctx.lineWidth = 1 / R.scale;
          ctx.stroke();
          ctx.restore();
        }
        const marked = new Set([R.hovered, R.selected, ...R.selectedSet]);
        for (const index of marked) {
          const element = index === null || index === undefined ? null : data.elements[index];
          if (element && !isBackgroundElement(element)) drawElement(element, index);
        }
      }
    } else if (!original) {
      const elementIndices = new Map();
      data.elements.forEach((element,index)=>{if(!elementIndices.has(element))elementIndices.set(element,index);});
      renderOrderedElements(data).forEach((element) => {
        drawElement(element, elementIndices.get(element));
      });
    }
    if (clientMask) {
      ctx.restore();
      // Outline the mask so its position and dimensions are verifiable.
      ctx.save();
      ctx.strokeStyle = "#00b0a0";
      ctx.setLineDash([6 / sTotal, 4 / sTotal]);
      ctx.lineWidth = 1.5 / sTotal;
      ctx.beginPath();
      if (clientMask.shapeType === 2) {
        ctx.ellipse(clientMask.cx, clientMask.cy, clientMask.width / 2, clientMask.height / 2, 0, 0, Math.PI * 2);
      } else {
        ctx.rect(
          clientMask.cx - clientMask.width / 2,
          clientMask.cy - clientMask.height / 2,
          clientMask.width,
          clientMask.height
        );
      }
      ctx.stroke();
      ctx.restore();
    }
    if (crop) ctx.restore(); // origin cross stays visible outside the crop
    if(targetCtx===screenCtx)drawGizmos();
    drawOriginCross();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    ctx = prevCtx;
    R.scale = prevScale;
  }

  function renderCanvas() {
    if (!R) return;
    const wrap = $("canvasWrap");
    const dpr = window.devicePixelRatio || 1;
    const cssW = wrap.clientWidth;
    const cssH = wrap.clientHeight;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    canvas.style.width = cssW + "px";
    canvas.style.height = cssH + "px";

    const { s, offX, offY } = viewTransform();
    canvas.dataset.viewScale=s;canvas.dataset.viewOffsetX=offX;canvas.dataset.viewOffsetY=offY;
    R.scale = s; // hit-testing / tooltip stroke logic reads this

    screenCtx.setTransform(1, 0, 0, 1, 0, 0);
    screenCtx.clearRect(0, 0, canvas.width, canvas.height);

    // screen-fixed checkerboard under the image bounds (transparency backdrop)
    const data = R.data;
    screenCtx.save();
    screenCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    screenCtx.fillStyle = R.outputHasTransparency ? getCheckerPattern() : "#ffffff";
    screenCtx.fillRect(offX, offY, data.image_size.width * s, data.image_size.height * s);
    screenCtx.restore();

    drawScene(screenCtx, s * dpr, offX * dpr, offY * dpr);

    const view = currentView();
    if ($("zoomLabel")) $("zoomLabel").textContent = Math.round(view.zoom * 100) + "%";
    positionLayerPill();
  }

  function canvasToImagePoint(event) {
    const rect = canvas.getBoundingClientRect();
    const { s, offX, offY } = viewTransform();
    return {
      x: (event.clientX - rect.left - offX) / s,
      y: (event.clientY - rect.top - offY) / s,
    };
  }

  function pointInElement(element, x, y) {
    const type = normalizeType(element.type);
    const center = imagePointToElementCenter(element);
    const angle = -elementRotationRad(element);
    const dx0 = x - center.x;
    const dy0 = y - center.y;
    const dx = dx0 * Math.cos(angle) - dy0 * Math.sin(angle);
    const dy = dx0 * Math.sin(angle) + dy0 * Math.cos(angle);

    if (type === "ellipse") {
      const rx = (element.size.rx || (element.size.width || 0) / 2) * R.ppu;
      const ry = (element.size.ry || (element.size.height || 0) / 2) * R.ppu;
      if (rx <= 0 || ry <= 0) return false;
      return (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1;
    }
    if (type === "triangle") {
      const width = (element.size.width || 0) * R.ppu;
      const triHeight = (element.size.height || 0) * R.ppu || (width * Math.sqrt(3) / 2);
      const vertices = [
        { x: 0, y: element.triangle_pivot==="box"?-triHeight/2:-2*triHeight/3 },
        { x: -width / 2, y: element.triangle_pivot==="box"?triHeight/2:triHeight/3 },
        { x: width / 2, y: element.triangle_pivot==="box"?triHeight/2:triHeight/3 },
      ];
      const crosses = [];
      for (let i = 0; i < 3; i++) {
        const a = vertices[i], b = vertices[(i + 1) % 3];
        crosses.push((dx - a.x) * (b.y - a.y) - (dy - a.y) * (b.x - a.x));
      }
      return crosses.every((v) => v >= 0) || crosses.every((v) => v <= 0);
    }
    const splat = type === "splat";
    const width = (element.size.width || 0) * R.ppu * (splat ? Number(element.scale?.x ?? 1) : 1);
    const height = (element.size.height || 0) * R.ppu * (splat ? Number(element.scale?.y ?? 1) : 1);
    return Math.abs(dx) <= width / 2 && Math.abs(dy) <= height / 2;
  }

  // Every shape under the point, topmost first. Nothing is pickable while the original is shown.
  function hitStack(x, y) {
    if(R?.data.animation)return [];
    const data = R.data, stack = [];
    if (R.view === "original") return stack;
    for (let i = data.elements.length - 1; i >= 0; i--) {
      if (!isBackgroundElement(data.elements[i]) && pointInElement(data.elements[i], x, y)) stack.push(i);
    }
    return stack;
  }

  function hitTest(x, y) {
    const stack = hitStack(x, y);
    return stack.length ? stack[0] : null;
  }

  // Clicking on the selected shape picks the one below it, cycling back to the top,
  // so shapes covered by others can still be selected.
  function cycleHit(x, y) {
    const stack = hitStack(x, y), at = R.selectedSet.size === 1 ? stack.indexOf(R.selected) : -1;
    return stack.length ? stack[(at + 1) % stack.length] : null;
  }

  function relativePosition(element) {
    return {
      x: element.center.x - R.origin.x / R.ppu,
      y: element.center.y + R.origin.y / R.ppu,
    };
  }

  function clearDetail() {
    $("infoEmpty").hidden = false;
    $("infoPanel").hidden = true;
  }

  function elementSizeText(element) {
    const type = normalizeType(element.type);
    if (type === "ellipse") {
      return `rx=${Number(element.size.rx || 0).toFixed(2)} ry=${Number(element.size.ry || 0).toFixed(2)}`;
    }
    if (type === "triangle") {
      return `base=${Number(element.size.width || 0).toFixed(2)} height=${Number(element.size.height || 0).toFixed(2)}`;
    }
    return `${Number(element.size.width || 0).toFixed(2)} × ${Number(element.size.height || 0).toFixed(2)}`;
  }

  function showDetail(element, index) {
    $("infoEmpty").hidden = true;
    $("infoPanel").hidden = false;
    const relative = relativePosition(element);
    $("infoId").textContent = element.id != null ? element.id : displayElementIndex(R.data, index);
    $("infoType").textContent = Gaussian.isGaussian(element) ? t("shapes.blurredCircle") : shapeDisplayName(element.type);
    $("infoCenter").textContent = `(${element.center.x.toFixed(2)}, ${element.center.y.toFixed(2)})`;
    $("infoRelative").textContent = `(${relative.x.toFixed(2)}, ${relative.y.toFixed(2)})`;
    $("infoSize").textContent = elementSizeText(element);
    $("infoRotation").textContent = `${elementRotationZ(element).toFixed(1)}°`;
  }

  function compressionCurrent(data = R?.data, job = R?.job) {
    return !data?.config?.quality || JSON.stringify(data.elements) === JSON.stringify(job.result.elements);
  }
  function nativeEditable(job=R?.job,data=R?.data){return !!(job?.result?.primeval_drawing&&(data?.config?.output_alpha??1)===1);}
  async function ensureNativeEdit(job,data){
    const key=JSON.stringify(data.elements);if(job.nativeEditKey===key)return;
    if(job.nativeEditPending){await job.nativeEditPending;return ensureNativeEdit(job,data);}
    const snapshot={config:{image_scale:data.config.image_scale},image_size:{...data.image_size},elements:JSON.parse(key)};
    job.nativeOriginalElements??=JSON.parse(job.primevalOriginalElements);
    job.nativeEditPending=(async()=>{const rendered=await NativeEdit.render(snapshot,job.result.primeval_drawing,job.nativeOriginalElements);job.nativeEditPng=rendered.data;job.nativeEditSvg=rendered.svg;job.nativeEditKey=key;})().finally(()=>{job.nativeEditPending=null;});
    await job.nativeEditPending;
  }
  function primevalCurrent(){
    return Boolean(R?.job?.result?.primeval_png&&R.data.config?.primeval_reference&&!R.job.primevalEdited);
  }
  function compressionPassed(data = R?.data, job = R?.job) {
    return !data?.config?.quality || (data.config.quality.classification !== "quality-regression" && compressionCurrent(data, job));
  }
  function compressionLuaFits(data = R?.data) {
    return !data?.config?.quality || data.elements.length + 2 <= data.config.num_primitives;
  }
  function updateCompressionReport() {
    const quality = R.data.config?.quality;
    $("compressionReport").hidden = !quality;
    const passed = compressionPassed();
    const current = compressionCurrent();
    $("topbarStatus").classList.toggle("quality-failed",!!quality&&!passed);
    if(quality) {
      $("compressionReport").dataset.valid = String(passed);
      $("compressionStatus").textContent = t(!current ? "compression.edited" : quality.classification === "pixel-perfect" ? "compression.perfect" : passed ? "compression.near" : "compression.failed");
      const cfg=R.data.config;
      $("compressionCounts").textContent=t("compression.counts",{native:cfg.native_controls+1,count:R.data.elements.length+1,budget:cfg.num_primitives});
      $("compressionMetrics").replaceChildren();
      const names={mae:"MAE",max_error:t("compression.maxError").replace(" ≤",""),ssim:"SSIM",differing_percent:t("compression.changed"),edge_mae:t("compression.edgeError").replace(" ≤",""),alpha_max:t("compression.alphaError").replace(" ≤",""),local_mae:t("compression.localError").replace(" ≤","")};
      for(const [key,label] of Object.entries(names)) {
        const tr=document.createElement("tr"),name=document.createElement("td"),value=document.createElement("td");
        name.textContent=label;value.textContent=Number(quality.metrics[key]).toFixed(key==="ssim"?4:2)+(key==="differing_percent"?"%":"");
        tr.append(name,value);$("compressionMetrics").appendChild(tr);
      }
      if(!passed)$("topbarStatus").textContent=$("compressionStatus").textContent;
    }
    for(const id of ["btnExportGIAOverlimit","btnExportGIAClassic","btnExportServerGIAOverlimit","btnExportServerGIAClassic","btnExportClientGIAOverlimit","btnExportClientGIAClassic"])$(id).disabled=false;
    refreshTemplateIndexState();
  }
  $("btnCompressionReport").addEventListener("click",()=>{
    if(!R?.data.config?.quality)return;
    downloadBlob(new Blob([JSON.stringify({image:R.job.name,controls:R.data.elements.length,...R.data.config,validation_current:compressionCurrent()},null,2)],{type:"application/json"}),`${currentExportBaseName()}_quality.json`);
  });
  function updateStats() {
    const data = R.data;
    const animated=!!data.animation, splat=isSplatData(data), luaOnly=animated||splat;
    // Pixel-perfect animations are exact: Load speed replaces Compact.
    const pixelAnimation=animated&&isPixelConfig(data.config);
    $("clientAnimationCompactField").hidden=!animated||pixelAnimation;
    $("clientAnimationLoadSpeedField").hidden=!pixelAnimation;
    $("animationLuaMethods").hidden=!animated;
    $("viewResult").classList.toggle("animation-result",animated);
    if(animated)$("showClientMask").checked=false;
    $("exportFileName").parentElement.querySelector(".hint").hidden=luaOnly;
    $("btnExportJSON").parentElement.hidden=false;$("btnCopyJSON").hidden=animated;$("btnExportFramesJSON").hidden=!animated;
    const jsonLabel=animated?"animation.videoJSON":"result.export.json";$("btnExportJSON").dataset.i18n=jsonLabel;$("btnExportJSON").textContent=t(jsonLabel);
    for(const id of ["btnExportCSS","btnCopyCSS"])$(id).parentElement.hidden=luaOnly;
    for(const id of ["btnExportSVG","btnExportPNG"])$(id).hidden=luaOnly;
    for(const group of document.querySelectorAll("#viewResult .gia-export-group")){const client=!!group.querySelector("#btnExportClientLua");group.hidden=luaOnly&&!client;if(client){$("btnExportClientGIAOverlimit").hidden=luaOnly;$("btnExportClientGIAClassic").hidden=luaOnly;}}
    $("splatExportNote").hidden=!splat;
    $("retrySectionFill").hidden=animated||R.job.config.mode==="outline";$("retrySectionOutline").hidden=animated||R.job.config.mode!=="outline";
    $("btnCleanTransparency").closest("section").hidden=luaOnly;
    $("resultOriginSection").hidden=animated;$("exportAllFormatsNote").hidden=luaOnly;
    const clientGroup=$("btnExportClientLua").closest(".gia-export-group"),title=clientGroup.querySelector(".gia-export-group__title");
    title.dataset.i18n=luaOnly?"result.export.gia.clientLua":"result.export.gia.clientTitle";title.textContent=t(title.dataset.i18n);
    clientGroup.querySelector(".gia-export-group__desc").hidden=luaOnly;
    const elements = visibleElements(data);
    const splatCount = elements.filter((el) => el.type === "splat").length;
    const gaussianCount = elements.filter(Gaussian.isGaussian).length;
    const ellipseCount = elements.filter((el) => normalizeType(el.type) === "ellipse" && !Gaussian.isGaussian(el)).length;
    const triangleCount = elements.filter((el) => normalizeType(el.type) === "triangle").length;
    const rectCount = elements.length - ellipseCount - triangleCount - gaussianCount - splatCount;
    $("statSplatRow").hidden = !splatCount;
    $("statSplat").textContent = String(splatCount);
    const mode = data.mode || "fill";
    const fillVariant = (data.config && data.config.fill_variant) || "mask";
    const modeText = mode === "fill"
      ? t(fillVariant === "png" ? "result.mode.fillPng" : "result.mode.fill")
      : t("result.mode.outline");

    $("statMode").textContent = animated ? t("animation.title") : splat ? "Splat" : data.config?.engine === "pixel-browser" ? t("pixel.method") : data.config?.engine === "primeval-browser" ? t("fitting.primitives") : data.config?.engine === "compression-browser" ? t("compression.name") : gaussianCount ? "GaussianImage" : modeText;
    $("statTotal").textContent = String(elements.length);
    $("statEllipse").textContent = String(ellipseCount);
    $("statGaussian").textContent = String(gaussianCount);
    $("statRect").textContent = String(rectCount);
    $("statTriangle").textContent = String(triangleCount);
    $("statImgSize").textContent = `${data.image_size.width}×${data.image_size.height}`;
    $("elemCountDisplay").textContent = t("result.canvas.elements", { n: elements.length });
    $("topbarStatus").textContent = t(data.config?.partial?"result.paused":"result.done", { count: data.elements_count, elapsed: data.elapsed_seconds });
    updateCompressionReport();

    const hasMask = Boolean(R.job.result.mask_gray);
    if (!hasMask) $("showMask").checked = false;
    $("showMask").disabled = !hasMask;
    $("showMask").parentElement.style.opacity = hasMask ? "1" : "0.45";

    const hasOriginal=hasOriginalSource();
    $("viewOriginal").hidden=!hasOriginal;
    $("previewCompareHint").hidden=!hasOriginal;
    $("showImage").disabled=!hasOriginal;
    $("showImage").parentElement.hidden=!hasOriginal;
    if(!hasOriginal){$("showImage").checked=false;R.view="fitted";}
    const compare = $("previewCompare");
    compare.hidden = mode !== "fill"||animated;
    if (mode !== "fill") R.view = "fitted";
    syncResultView();
    if (mode === "fill") {
      const assets = ensureJobAssets(R.job);
      updateFittedThumb();
      if (hasOriginal) $("originalThumb").src = assets.base.toDataURL("image/png");
      else $("originalThumb").removeAttribute("src");
      $("nativePreview").hidden = !assets.native;
      $("differencePreview").hidden = !assets.difference;
      if(assets.native)$("nativeThumb").src = assets.native.toDataURL("image/png");
      else $("nativeThumb").removeAttribute("src");
      if(assets.difference)$("differenceThumb").src = assets.difference.toDataURL("image/png");
      else $("differenceThumb").removeAttribute("src");
    }
  }

  function fillRetryInputs(job) {
    const cfg = job.config || {};
    const isFill = (cfg.mode || "fill") === "fill";
    $("retrySectionFill").hidden = !isFill;
    $("retrySectionOutline").hidden = isFill;
    if (isFill) {
      const allowed=cfg.allowed_shapes || ["triangle"];
      $("retryFitMethod").value=allowed.includes("blurred_circle")?"gaussian":cfg.fit_method==="splat"?"splat":cfg.fit_method==="pixel"?"pixel":cfg.fit_method==="primeval"||cfg.fit_method==="compression"?"primeval":"legacy";
      $("retryNumPrims").removeAttribute("max");$("retryNumPrims").min="1";
      $("retryNumPrims").value=cfg.num_primitives ?? 2000;
      $("retryImageScale").value=cfg.image_scale ?? 1;
      $("retryOutputAlpha").value=Math.round((cfg.output_alpha ?? 1)*100);
      for(const [id,shape] of shapePairs)$("retryShape"+id).checked=shape===(allowed.find(s=>["circle","rect","triangle","mixed"].includes(s)) || "mixed");
      $("retryPrimevalSpeed").value=cfg.primeval_turbo?"turbo":"fast";
      $("retryPrimevalResolution").value=cfg.primeval_resolution || 512;
      $("retryAiUpscale").checked=!!R.job.config.ai_upscale;
      $("retryFocusDetail").checked=cfg.focus?cfg.focus.enabled!==false||!cfg.primeval_turbo:true;
      setExperiments("retry",cfg.primeval_experiments);
      $("retryGaussianAlgorithm").value=cfg.gaussian_algorithm || "gaussianimage";
      $("retryGaussianIterations").value=cfg.gaussian_iterations || 600;
      $("retryGaussianResolution").value=cfg.gaussian_resolution || 512;
      $("retrySplatIterations").value=cfg.splat_iterations || 3000;
      $("retrySplatResolution").value=cfg.splat_resolution || 512;
      syncRetryShapeLabels();
    } else {
      $("retryPrimSize").value = cfg.primitive_size != null ? cfg.primitive_size : 30;
      $("retrySpacing").value = cfg.spacing != null ? cfg.spacing : 0.9;
      $("retryPrecision").value = cfg.precision != null ? cfg.precision : 0.3;
    }
  }

  function retryJob(job, overrides) {
    // Mirrors the Flask /retry route: same image, old config with overrides.
    const cfg = Object.assign({}, job.config, overrides);
    const newJob = createJob(job.file, job.thumbUrl, cfg);
    if(job.screenSizing)newJob.screenSizing=structuredClone(job.screenSizing);
    jobs.push(newJob);
    setView("upload");
    pumpQueue();
  }

  const retryShapeInputs = Array.from(document.querySelectorAll("#retryShapeChecks .shape-check input"));
  function syncRetryShapeLabels() {
    const method=$("retryFitMethod").value;
    if(method!=="splat"&&method!=="pixel")orderFitShapes("retry", method);
    $("retryShapeChecks").hidden=method==="gaussian"||method==="splat"||method==="pixel";
    $("retryPixelHint").hidden=method!=="pixel";
    $("retryNumPrims").closest(".config-row").hidden=method==="pixel";
    $("retrySplatHint").hidden=method!=="splat";
    $("retrySplatSettings").hidden=method!=="splat";
    $("retryOutputAlphaRow").hidden=method==="splat"||method==="pixel";
    $("retryGaussianSettings").hidden=method!=="gaussian";
    $("retryPrimevalSettings").hidden=method!=="primeval";
    $("retryMixedShapeHint").hidden=!(method==="primeval"&&$("retryShapeMixed").checked&&$("retryPrimevalSpeed").value!=="turbo");
    $("retryFocusSettings").hidden=!(method==="primeval"&&$("retryPrimevalSpeed").value==="turbo");
    $("retryContourHint").hidden=$("retryFocusSettings").hidden;
    $("retryExperimentalSettings").hidden=$("retryFocusSettings").hidden;
    retryShapeInputs.forEach(input=>input.closest(".shape-check").classList.toggle("active",input.checked));
  }
  $("retryFitMethod").addEventListener("change",syncRetryShapeLabels);
  retryShapeInputs.forEach(input=>input.addEventListener("change",syncRetryShapeLabels));
  $("retryPrimevalSpeed").addEventListener("change",syncRetryShapeLabels);
  $("btnRetryFill").addEventListener("click",()=>{
    if(!R||!validControlCount($("retryNumPrims")))return;
    const method=$("retryFitMethod").value;
    if(method==="primeval"&&!$("retryPrimevalResolution").reportValidity())return;
    if(method==="splat"&&!($("retrySplatIterations").reportValidity()&&$("retrySplatResolution").reportValidity()))return;
    const shapes=method==="gaussian"?["blurred_circle"]:method==="splat"?["splat"]:method==="pixel"?["rect"]:[selectedFitShape("retry")];
    const previousFocus=R.job.config.focus||{automatic:true,areas:[]};
    const turbo=method==="primeval"&&$("retryPrimevalSpeed").value==="turbo";
    retryJob(R.job,{
      focus:{enabled:turbo&&$("retryFocusDetail").checked,automatic:previousFocus.automatic!==false,areas:(previousFocus.areas||[]).map(area=>area.slice())},
      fit_method:method,num_primitives:Number($("retryNumPrims").value),allowed_shapes:shapes,
      image_scale:Number($("retryImageScale").value)||1,
      output_alpha:method==="splat"||method==="pixel"?1:Math.max(0,Math.min(100,Number($("retryOutputAlpha").value)))/100,
      splat_iterations:Math.max(1,Math.round(Number($("retrySplatIterations").value)||3000)),
      splat_resolution:Math.max(32,Math.round(Number($("retrySplatResolution").value)||512)),splat_seed:0,
      primeval_turbo:method==="primeval"&&$("retryPrimevalSpeed").value==="turbo",
      primeval_speed:$("retryPrimevalSpeed").value==="turbo"?"fast":$("retryPrimevalSpeed").value,
      primeval_resolution:Number($("retryPrimevalResolution").value)||512,primeval_seed:42,
      ai_upscale:method==="primeval"&&$("retryAiUpscale").checked,
      primeval_experiments:turbo?readExperiments("retry"):[],
      primeval_contour_smoothing:turbo?1:0,
      gaussian_algorithm:$("retryGaussianAlgorithm").value,
      gaussian_iterations:Math.max(1,Math.round(Number($("retryGaussianIterations").value)||600)),
      gaussian_resolution:Number($("retryGaussianResolution").value)||512,
      primitives:shapes.map(shape=>({shape,color:"#ffffff"})),
    });
  });
  $("btnRetryOutline").addEventListener("click", () => {
    if (!R) return;
    retryJob(R.job, {
      primitive_size: Number($("retryPrimSize").value) || 30,
      spacing: Number($("retrySpacing").value) || 0.9,
      precision: Number($("retryPrecision").value) || 0.3,
    });
  });

  function showResult(job, keepState) {
    if (R && R.job !== job && R.job.historyDirty) saveHistory(R.job);
    shownJob = job;
    const data = job.result;
    const keepOrigin = keepState && R && R.job === job ? R.origin : null;
    R = {
      job,
      data,
      ppu: (data.config && data.config.pixel_per_unit) || (data.config && data.config.primitive_size) || 1,
      origin: keepOrigin || job.importOrigin || (job.savedOrigin && { ...job.savedOrigin }) || { x: data.image_center.x, y: data.image_center.y },
      scale: 1,
      hovered: null,
      selected: keepState && R && R.job === job ? R.selected : null,
      selectedSet: keepState && R && R.job === job ? R.selectedSet : new Set(),
      view: keepState && R && R.job === job ? R.view : "fitted",
      outputHasTransparency: Boolean(data.config && data.config.output_has_transparency),
    };
    if (!job.editUndo) { job.editUndo = []; job.editRedo = []; }
    $("exportFileName").value = job.exportName ?? job.baseName;
    $("originX").value = R.origin.x;
    $("originY").value = R.origin.y;
    fillRetryInputs(job);
    setView("result");
    updateStats();
    refreshSelectionUI();
    // cleanup only applies to transparent outputs (PNG mode)
    $("btnCleanTransparency").disabled = !R.outputHasTransparency;
    updateClientGiaNote();
    $("cleanupStatus").textContent = "";
    $("coordsDisplay").textContent = t("result.canvas.coords", { coords: "—" });
    animationPreview.show();
    renderCanvas(); // setView already forced layout; render synchronously so
                    // the canvas is correct even in background tabs

  }

  ["showImage", "showMask", "showFill", "showBorder", "showOrigin", "cropToImage", "showClientMask"].forEach((id) => {
    $(id).addEventListener("change", renderCanvas);
  });

  /* Fitted result / Original: swaps the main canvas so the two can be compared at the same zoom. */
  function hasOriginalSource() {
    return Boolean(R && R.data.config?.engine!=="import-browser" && ensureJobAssets(R.job).base);
  }
  function syncResultView() {
    const original = Boolean(R && R.view === "original");
    $("viewFitted").setAttribute("aria-pressed", String(!original));
    $("viewOriginal").setAttribute("aria-pressed", String(original));
  }

  function setResultView(view) {
    if (!R || R.view === view || (view === "original" && !hasOriginalSource())) return;
    R.view = view;
    R.hovered = null;
    $("tooltip").hidden = true;
    syncResultView();
    renderCanvas();
  }
  $("viewFitted").addEventListener("click", () => setResultView("fitted"));
  $("viewOriginal").addEventListener("click", () => setResultView("original"));

  /* ── zoom / pan / pinch interactions ── */

  $("btnResetView").addEventListener("click", resetView);

  canvas.addEventListener("wheel", (event) => {
    if (!R) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    // trackpad pinch arrives as ctrlKey+wheel with fine deltas
    const k = event.ctrlKey ? 0.012 : 0.0022;
    const factor = Math.exp(-event.deltaY * k);
    zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
  }, { passive: false });

  const pointers = new Map(); // pointerId -> {x, y}
  let dragMoved = false;
  let dragAccum = 0;
  let pinchStart = null;      // {dist, zoom}

  let gizmoDrag=null;
  function gizmoPoints(){
    if(!R||R.selected===null||R.selected<0||R.view==="original")return null;
    const el=R.data.elements[R.selected];if(!el||isBackgroundElement(el))return null;
    const splatX=el.type==='splat'?Number(el.scale?.x??1):1,splatY=el.type==='splat'?Number(el.scale?.y??1):1;
    const c=imagePointToElementCenter(el),a=elementRotationRad(el),actualW=(el.size.width||el.size.rx*2||1)*R.ppu/2*splatX,actualH=(el.size.height||el.size.ry*2||1)*R.ppu/2*splatY,w=Math.max(actualW,12/R.scale),h=Math.max(actualH,12/R.scale);
    const point=(x,y)=>({x:c.x+x*Math.cos(a)-y*Math.sin(a),y:c.y+x*Math.sin(a)+y*Math.cos(a)});
    return {el,c,w,h,a,actualW,actualH,corners:[point(-w,-h),point(w,-h),point(w,h),point(-w,h)],edges:[point(0,-h),point(w,0),point(0,h),point(-w,0)],rotate:point(0,-h-28/R.scale)};
  }
  function drawGizmos(){const savedScale=R.scale;R.scale=viewTransform().s;const g=gizmoPoints();if(!g){R.scale=savedScale;return;}const r=6/R.scale;ctx.save();ctx.strokeStyle='#38bdf8';ctx.fillStyle='#fff';ctx.lineWidth=2/R.scale;ctx.beginPath();g.corners.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.stroke();ctx.beginPath();ctx.moveTo((g.corners[0].x+g.corners[1].x)/2,(g.corners[0].y+g.corners[1].y)/2);ctx.lineTo(g.rotate.x,g.rotate.y);ctx.stroke();for(const p of [...g.corners,...g.edges,g.rotate,g.c]){ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fill();ctx.stroke();}ctx.restore();R.scale=savedScale;}
  canvas.addEventListener('pointermove',event=>{if(pointers.size)return;const g=gizmoPoints();if(!g){canvas.style.cursor='';return;}const p=canvasToImagePoint(event),handle=GizmoResize.hit(g,p,9/R.scale);if(handle){const angle=g.a+(handle.axis==='y'?Math.PI/2:0);canvas.style.cursor=handle.axis==='xy'?'nwse-resize':['ew-resize','nwse-resize','ns-resize','nesw-resize'][((Math.round(angle/(Math.PI/4))%4)+4)%4];}else canvas.style.cursor='';});
  canvas.addEventListener("pointerdown", (event) => {
    if (!R) return;
    canvas.dataset.transformAxis='';
    if (event.button !== 0 && event.button !== 1) return;
    if(event.button===1)event.preventDefault();
    try { canvas.setPointerCapture(event.pointerId); } catch (e) { /* synthetic/expired pointer */ }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragMoved = false;
    dragAccum = 0;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: currentView().zoom };
      gizmoDrag=null;
      elementDrag = null; // a second finger means pinch, not element move
    }
    if(event.button===1){gizmoDrag=null;elementDrag=null;return;}
    const g=gizmoPoints(),p=canvasToImagePoint(event);
    if(g&&!originArmed&&pointers.size===1){
      const rotate=Math.hypot(p.x-g.rotate.x,p.y-g.rotate.y)<12/R.scale;
      const handle=GizmoResize.hit(g,p,9/R.scale);
      const scale=!!handle&&Math.hypot(p.x-g.c.x,p.y-g.c.y)>5/R.scale;
      if(rotate||scale){canvas.dataset.transformAxis=rotate?'rotate':handle.axis;gizmoDrag={index:R.selected,c:g.c,angle:Math.atan2(p.y-g.c.y,p.x-g.c.x),distance:Math.hypot(p.x-g.c.x,p.y-g.c.y),original:JSON.parse(JSON.stringify(g.el)),rotate,box:{...g,w:g.actualW,h:g.actualH},startPoint:p,side:handle?.side,axis:handle?.axis,startLocal:{x:(p.x-g.c.x)*Math.cos(elementRotationRad(g.el))+(p.y-g.c.y)*Math.sin(elementRotationRad(g.el)),y:-(p.x-g.c.x)*Math.sin(elementRotationRad(g.el))+(p.y-g.c.y)*Math.cos(elementRotationRad(g.el))},undo:JSON.stringify(R.data.elements),pushed:false};return;}
    }
    // grabbing an element starts a move gesture instead of a pan
    if (!originArmed && pointers.size === 1) {
      const point = canvasToImagePoint(event);
      // a selected shape under the pointer is grabbed even when others cover it
      const stack = hitStack(point.x, point.y), grabbed = stack.find((i) => R.selectedSet.has(i));
      const hit = g&&Math.hypot(point.x-g.c.x,point.y-g.c.y)<12/R.scale?R.selected:grabbed ?? (stack.length ? stack[0] : null);
      if (hit !== null) {
        if (!R.selectedSet.has(hit)) {
          if (event.ctrlKey || event.metaKey || event.shiftKey) R.selectedSet.add(hit);
          else { R.selectedSet.clear(); R.selectedSet.add(hit); }
          R.selected = hit;
          suppressSelectClick = true; // selection handled here — don't let the
                                      // trailing click event toggle it back
          refreshSelectionUI();
          renderCanvas();
        }
        const indices = [...R.selectedSet];
        elementDrag = {
          startX: point.x, startY: point.y, indices,
          origCenters: indices.map((i) => ({ x: R.data.elements[i].center.x, y: R.data.elements[i].center.y })),
          undoJson: JSON.stringify(R.data.elements),
          pushed: false,
        };
      }
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!R || !pointers.has(event.pointerId)) return;
    const prev = pointers.get(event.pointerId);
    const dx = event.clientX - prev.x;
    const dy = event.clientY - prev.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size === 2 && pinchStart) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 0 && pinchStart.dist > 0) {
        const rect = canvas.getBoundingClientRect();
        const midX = (a.x + b.x) / 2 - rect.left;
        const midY = (a.y + b.y) / 2 - rect.top;
        const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinchStart.zoom * (dist / pinchStart.dist)));
        zoomAt(midX, midY, target / currentView().zoom);
      }
      dragMoved = true;
      return;
    }

    if(gizmoDrag&&pointers.size===1){
      const g=gizmoDrag,p=canvasToImagePoint(event),el=R.data.elements[g.index];
      if(!g.pushed){pushUndoSnapshot(g.undo);g.pushed=true;}
      if(g.rotate){const a=elementRotationZ(g.original)-(Math.atan2(p.y-g.c.y,p.x-g.c.x)-g.angle)*180/Math.PI;el.rotation=typeof g.original.rotation==='object'?{...g.original.rotation,z:a}:a;}
      else if(g.side!==null&&g.side!==undefined){const result=GizmoResize.resize(g.box,g.startPoint,p,g.side,0.01*R.ppu);el.size=Object.fromEntries(Object.entries(g.original.size).map(([k,v])=>[k,typeof v==='number'?v*(['rx','width'].includes(k)?result.sx:result.sy):v]));el.center.x=result.c.x/R.ppu;el.center.y=-result.c.y/R.ppu;}
      else {const a=elementRotationRad(g.original),dx=p.x-g.c.x,dy=p.y-g.c.y,lx=dx*Math.cos(a)+dy*Math.sin(a),ly=-dx*Math.sin(a)+dy*Math.cos(a);const sx=g.axis==='y'?1:Math.max(0.01,Math.abs(lx)/Math.max(1e-9,Math.abs(g.startLocal.x))),sy=g.axis==='x'?1:Math.max(0.01,Math.abs(ly)/Math.max(1e-9,Math.abs(g.startLocal.y)));el.size=Object.fromEntries(Object.entries(g.original.size).map(([k,v])=>[k,typeof v==='number'?v*(['rx','width'].includes(k)?sx:sy):v]));}
      elementDragged=true;refreshSelectionUI();scheduleRender();return;
    }
    if (elementDrag && pointers.size === 1) {
      const point = canvasToImagePoint(event);
      const dwx = (point.x - elementDrag.startX) / R.ppu;
      const dwy = -(point.y - elementDrag.startY) / R.ppu;
      if (dwx !== 0 || dwy !== 0) {
        if (!elementDrag.pushed) { pushUndoSnapshot(elementDrag.undoJson); elementDrag.pushed = true; }
        elementDrag.indices.forEach((idx, k) => {
          const el = R.data.elements[idx];
          el.center.x = elementDrag.origCenters[k].x + dwx;
          el.center.y = elementDrag.origCenters[k].y + dwy;
        });
        elementDragged = true;
        refreshSelectionUI();
        scheduleRender();
      }
      return;
    }

    if (pointers.size === 1 && (dx !== 0 || dy !== 0)) {
      const view = currentView();
      view.panX += dx;
      view.panY += dy;
      dragAccum += Math.abs(dx) + Math.abs(dy);
      if (dragAccum > 3) dragMoved = true; // small jitter still counts as a click
      canvas.classList.add("dragging");
      scheduleRender();
    }
  });

  function endPointer(event) {
    if (R && (gizmoDrag?.pushed || elementDrag?.pushed)) scheduleFittedThumb(); // a drag changed geometry
    if (pointers.has(event.pointerId)) pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 0) canvas.classList.remove("dragging");
    gizmoDrag=null;
    elementDrag = null; // elementDragged persists until the click event fires
  }
  canvas.addEventListener("auxclick",event=>{if(event.button===1)event.preventDefault();});
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);

  canvas.addEventListener("mousemove", (event) => {
    if (!R) return;
    if (pointers.size > 0) return; // panning/pinching — skip hover work
    const point = canvasToImagePoint(event);
    const worldX = point.x / R.ppu;
    const worldY = -point.y / R.ppu;
    $("coordsDisplay").textContent = t("result.canvas.coords", { coords: `(${worldX.toFixed(2)}, ${worldY.toFixed(2)})` });

    const nextHovered = cycleHit(point.x, point.y); // highlight what a click would select
    if (nextHovered !== R.hovered) {
      R.hovered = nextHovered;
      renderCanvas();
    }

    const tooltip = $("tooltip");
    if (R.hovered !== null && R.hovered !== R.selected) {
      const element = R.data.elements[R.hovered];
      const relative = relativePosition(element);
      tooltip.hidden = false;
      tooltip.innerHTML = [
        `<b>#${displayElementIndex(R.data, R.hovered)}</b> ${shapeDisplayName(element.type)}`,
        `${t("result.info.center")}: (${element.center.x.toFixed(2)}, ${element.center.y.toFixed(2)})`,
        `${t("result.info.relative")}: (${relative.x.toFixed(2)}, ${relative.y.toFixed(2)})`,
        `${t("result.info.size")}: ${elementSizeText(element)}`,
        `${t("result.info.rotation")}: ${elementRotationZ(element).toFixed(1)}°`,
      ].join("<br>");
      const wrapRect = $("canvasWrap").getBoundingClientRect();
      tooltip.style.left = `${event.clientX - wrapRect.left + 14}px`;
      tooltip.style.top = `${event.clientY - wrapRect.top + 14}px`;
    } else {
      tooltip.hidden = true;
    }
  });

  canvas.addEventListener("mouseleave", () => {
    if (!R) return;
    R.hovered = null;
    $("tooltip").hidden = true;
    renderCanvas();
  });

  canvas.addEventListener("click", (event) => {
    if (!R) return;
    if (dragMoved) { dragMoved = false; return; } // pan gestures don't select
    if (elementDragged) { elementDragged = false; suppressSelectClick = false; return; } // element move, not a select
    if (suppressSelectClick) { suppressSelectClick = false; return; } // pointerdown already selected
    const point = canvasToImagePoint(event);
    // origin placement: armed "Pick on canvas" tool, or Alt+click shortcut
    // (right-click no longer changes the origin — it was too easy to hit)
    if (originArmed || event.altKey) {
      setOriginPoint(point);
      disarmOriginPick();
      return;
    }
    const multi = event.ctrlKey || event.metaKey || event.shiftKey;
    const hit = multi ? hitTest(point.x, point.y) : cycleHit(point.x, point.y);
    if (multi && hit !== null) {
      if (R.selectedSet.has(hit)) {
        R.selectedSet.delete(hit);
        if (R.selected === hit) {
          R.selected = R.selectedSet.size ? [...R.selectedSet][R.selectedSet.size - 1] : null;
        }
      } else {
        R.selectedSet.add(hit);
        R.selected = hit;
      }
    } else {
      R.selectedSet.clear();
      if (hit !== null) R.selectedSet.add(hit);
      R.selected = hit;
    }
    R.hovered = null;
    renderCanvas();
    refreshSelectionUI();
  });

  $("originX").addEventListener("change", () => {
    if (!R) return;
    R.origin.x = Number($("originX").value || 0);
    if (R.selected !== null) showDetail(R.data.elements[R.selected], R.selected);
    renderCanvas();
  });
  $("originY").addEventListener("change", () => {
    if (!R) return;
    R.origin.y = Number($("originY").value || 0);
    if (R.selected !== null) showDetail(R.data.elements[R.selected], R.selected);
    renderCanvas();
  });
  $("btnResetOrigin").addEventListener("click", () => {
    if (!R) return;
    R.origin = { x: R.data.image_center.x, y: R.data.image_center.y };
    $("originX").value = R.origin.x;
    $("originY").value = R.origin.y;
    if (R.selected !== null) showDetail(R.data.elements[R.selected], R.selected);
    renderCanvas();
  });

  window.addEventListener("resize", () => { if (activeView === "result") renderCanvas(); });

  /* ════════════════════ result editor (edit mode) ════════════════════ */

  // editing is always available — no separate edit mode
  let originArmed = false;
  let elementDrag = null;         // active move gesture (see pointer handlers)
  let elementDragged = false;     // suppresses the click that ends a move
  let suppressSelectClick = false; // pointerdown already changed the selection

  function updateEditButtons() {
    const job = R && R.job;
    $("btnUndo").disabled = !(job && job.editUndo && job.editUndo.length);
    $("btnRedo").disabled = !(job && job.editRedo && job.editRedo.length);
    $("btnDeleteSel").disabled = !(R && R.selectedSet.size);
  }

  /* Undo/redo are per-job element-array snapshots (elements are small plain
   * objects; a 400-primitive job snapshots at ~100 KB, stack capped at 30). */
  /* The "Fitted result" thumbnail follows edits: an unedited result shows its
   * render, an edited one a clean drawing of the current shapes (no selection,
   * origin, mask or underlay), refreshed shortly after each change. */
  function scheduleFittedThumb() {
    markHistoryDirty();
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(updateFittedThumb, 250);
  }
  function updateFittedThumb() {
    if (!R || $("previewCompare").hidden) return;
    const job = R.job, assets = ensureJobAssets(job);
    const edited = job.result.primeval_png ? job.primevalEdited : Boolean(job.editUndo && job.editUndo.length);
    if (!edited && !job.result.primeval_drawing && !job.result.config?.partial && assets.preview) { $("previewImg").src = assets.preview.toDataURL("image/png"); return; }
    const { width, height } = R.data.image_size, scale = Math.min(1, 320 / Math.max(width, height));
    const thumb = document.createElement("canvas");
    thumb.width = Math.max(1, Math.round(width * scale)); thumb.height = Math.max(1, Math.round(height * scale));
    thumbRendering = true;
    try { drawScene(thumb.getContext("2d"), scale, 0, 0); } finally { thumbRendering = false; }
    $("previewImg").src = thumb.toDataURL("image/png");
  }

  function pushUndoSnapshot(json) {
    const job = R.job;
    if(job.result.primeval_png)job.primevalEdited=true;
    if (!job.editUndo) { job.editUndo = []; job.editRedo = []; }
    job.editUndo.push(json !== undefined ? json : JSON.stringify(R.data.elements));
    if (job.editUndo.length > 30) job.editUndo.shift();
    job.editRedo.length = 0;
    updateEditButtons();
    scheduleFittedThumb();
  }

  function restoreElements(json) {
    if(R.job.result.primeval_png)R.job.primevalEdited=json!==R.job.primevalOriginalElements;
    R.data.elements = JSON.parse(json);
    R.data.elements_count = R.data.elements.length;
    refreshTemplateIndexState();
    R.selectedSet.clear();
    R.selected = null;
    R.hovered = null;
    refreshSelectionUI();
    updateStats();
    renderCanvas();
    scheduleFittedThumb();
  }

  function doUndo() {
    const job = R && R.job;
    if (!job || !job.editUndo || !job.editUndo.length) return;
    job.editRedo.push(JSON.stringify(R.data.elements));
    restoreElements(job.editUndo.pop());
    updateEditButtons();
  }

  function doRedo() {
    const job = R && R.job;
    if (!job || !job.editRedo || !job.editRedo.length) return;
    job.editUndo.push(JSON.stringify(R.data.elements));
    restoreElements(job.editRedo.pop());
    updateEditButtons();
  }

  function deleteSelection() {
    if (!R || !R.selectedSet.size) return;
    pushUndoSnapshot();
    const doomed = [...R.selectedSet].sort((a, b) => b - a);
    for (const idx of doomed) R.data.elements.splice(idx, 1);
    R.data.elements_count = R.data.elements.length;
    refreshTemplateIndexState();
    R.selectedSet.clear();
    R.selected = null;
    R.hovered = null;
    refreshSelectionUI();
    updateStats();
    renderCanvas();
  }

  // Radius around the element centre that contains the whole shape (image px).
  function elementReach(element) {
    const size = element.size || {};
    const splat = element.type === "splat";
    const w = (size.width || (size.rx || 0) * 2) * (splat ? Number(element.scale?.x ?? 1) : 1);
    const h = (size.height || (size.ry || 0) * 2) * (splat ? Number(element.scale?.y ?? 1) : 1);
    return Math.hypot(w, h) * R.ppu;
  }

  // Points inside the shape on a 24x24 grid over its reach (its centre if tiny).
  function elementSamples(element) {
    const c = imagePointToElementCenter(element), r = elementReach(element), points = [];
    for (let gy = 0; gy < 24; gy++) for (let gx = 0; gx < 24; gx++) {
      const x = c.x - r + (gx + 0.5) * r / 12, y = c.y - r + (gy + 0.5) * r / 12;
      if (pointInElement(element, x, y)) points.push({ x, y });
    }
    return points.length ? points : [c];
  }

  // Whether two shapes overlap: points inside either one fall inside the other.
  function elementsOverlap(a, b, samples) {
    const ca = imagePointToElementCenter(a), cb = imagePointToElementCenter(b);
    if (Math.hypot(ca.x - cb.x, ca.y - cb.y) > elementReach(a) + elementReach(b)) return false;
    const of = (e) => { if (!samples.has(e)) samples.set(e, elementSamples(e)); return samples.get(e); };
    return of(a).some((q) => pointInElement(b, q.x, q.y)) || of(b).some((q) => pointInElement(a, q.x, q.y));
  }

  // The nearest unselected shape above (dir 1) or below (dir -1) that overlaps
  // `element` in `elements`, or null; stepping past it is the next visible change.
  function nextOverlap(elements, element, dir, chosen, samples) {
    for (let j = elements.indexOf(element) + dir; j >= 0 && j < elements.length; j += dir) {
      const other = elements[j];
      if (chosen.has(other) || isBackgroundElement(other)) continue;
      if (elementsOverlap(element, other, samples)) return other;
    }
    return null;
  }

  /* Layer steps: each selected shape moves past the next shape that overlaps it,
   * up (1) or down (-1), so every step changes the picture; shapes in between
   * that do not touch it keep their order. One undo entry. */
  function stepSelection(dir) {
    if (!R || !R.selectedSet.size || R.view === "original") return;
    const elements = R.data.elements.slice(), samples = new Map();
    const order = [...R.selectedSet].sort((a, b) => (b - a) * dir);
    const chosen = new Set(order.map((i) => elements[i])), primary = R.selected !== null ? elements[R.selected] : null;
    let moved = false;
    for (const element of order.map((i) => elements[i])) {
      const target = nextOverlap(elements, element, dir, chosen, samples);
      if (!target) continue;
      elements.splice(elements.indexOf(element), 1);
      elements.splice(elements.indexOf(target) + (dir > 0 ? 1 : 0), 0, element);
      moved = true;
    }
    if (!moved) return;
    pushUndoSnapshot();
    R.data.elements = elements;
    R.selectedSet = new Set([...chosen].map((element) => elements.indexOf(element)));
    R.selected = primary ? elements.indexOf(primary) : null;
    R.hovered = null;
    refreshTemplateIndexState();
    refreshSelectionUI();
    updateStats();
    renderCanvas();
  }

  // Which steps can change the picture, refreshed when the selection or shapes change.
  function syncLayerSteps() {
    if (!R) return;
    const steps = { up: false, down: false, position: "" };
    if (R.selectedSet.size) {
      const elements = R.data.elements, samples = new Map(), chosen = new Set([...R.selectedSet].map((i) => elements[i]));
      steps.up = [...chosen].some((e) => nextOverlap(elements, e, 1, chosen, samples));
      steps.down = [...chosen].some((e) => nextOverlap(elements, e, -1, chosen, samples));
      const total = elements.filter((e) => !isBackgroundElement(e)).length;
      if (R.selected !== null) steps.position = `${displayElementIndex(R.data, R.selected) + 1}/${total}`;
    }
    R.layerSteps = steps;
    positionLayerPill();
  }

  /* Floating layer controls just below the primary selection (above it when
   * there is no room), clamped to the canvas; hidden without a selection. */
  function positionLayerPill() {
    const pill = $("layerPill"), element = R && R.selected !== null ? R.data.elements[R.selected] : null;
    const show = Boolean(element && R.view !== "original" && R.layerSteps);
    pill.hidden = !show;
    if (!show) return;
    $("btnLayerUp").disabled = !R.layerSteps.up;
    $("btnLayerDown").disabled = !R.layerSteps.down;
    $("btnLayerUp").title = `${t("result.edit.layerUp")} (Ctrl+])`;
    $("btnLayerDown").title = `${t("result.edit.layerDown")} (Ctrl+[)`;
    $("layerPos").textContent = R.layerSteps.position;
    const { s, offX, offY } = viewTransform(), points = elementSamples(element), wrap = $("canvasWrap");
    const xs = points.map((q) => q.x), ys = points.map((q) => q.y);
    const w = pill.offsetWidth, h = pill.offsetHeight, gap = 22;
    let x = (Math.min(...xs) + Math.max(...xs)) / 2 * s + offX - w / 2, y = Math.max(...ys) * s + offY + gap;
    if (y + h > wrap.clientHeight - 4) y = Math.min(...ys) * s + offY - gap - h;
    pill.style.left = Math.round(Math.min(Math.max(x, 4), wrap.clientWidth - w - 4)) + "px";
    pill.style.top = Math.round(Math.min(Math.max(y, 4), wrap.clientHeight - h - 4)) + "px";
  }

  $("btnUndo").addEventListener("click", doUndo);
  $("btnLayerUp").addEventListener("click", () => stepSelection(1));
  $("btnLayerDown").addEventListener("click", () => stepSelection(-1));
  $("btnRedo").addEventListener("click", doRedo);
  $("btnDeleteSel").addEventListener("click", deleteSelection);

  function refreshSelectionUI() {
    if (!R) return;
    if (R.selected !== null && R.data.elements[R.selected]) {
      showDetail(R.data.elements[R.selected], R.selected);
    } else {
      clearDetail();
    }
    syncEditPanel();
    updateEditButtons();
    syncLayerSteps();
  }

  /* ── edit panel (properties of the primary selection) ── */

  let editPanelSyncing = false;

  function syncEditPanel() {
    const panel = $("editPanel");
    const el = R && R.selected !== null ? R.data.elements[R.selected] : null;
    const show = Boolean(el);
    panel.hidden = !show;
    if (!show) return;
    editPanelSyncing = true;
    const type = normalizeType(el.type);
    $("editShape").value=type;
    // A splat cannot become another shape: its size and scale mean something else.
    $("editShape").closest(".form-field").hidden=type==="splat";
    $("editX").value = Number(el.center.x).toFixed(2);
    $("editY").value = Number(el.center.y).toFixed(2);
    if (type === "ellipse") {
      $("editSizeALabel").textContent = "rx";
      $("editSizeBLabel").textContent = "ry";
      $("editSizeA").value = Number(el.size.rx || 0).toFixed(2);
      $("editSizeB").value = Number(el.size.ry || 0).toFixed(2);
    } else {
      $("editSizeALabel").textContent = t("result.edit.width");
      $("editSizeBLabel").textContent = t("result.edit.height");
      $("editSizeA").value = Number(el.size.width || 0).toFixed(2);
      $("editSizeB").value = Number(el.size.height || 0).toFixed(2);
    }
    $("editRot").value = elementRotationZ(el).toFixed(1);
    $("editColor").value = normalizeHexColor(el.color);
    const a = Number(el.alpha);
    $("editAlpha").value = Math.round((Number.isFinite(a) ? Math.min(Math.max(a, 0), 1) : 0.5) * 100);
    editPanelSyncing = false;
  }

  function normalizeHexColor(color) {
    if (Array.isArray(color)) {
      const h = (v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, "0");
      return "#" + h(color[0]) + h(color[1]) + h(color[2]);
    }
    if (typeof color === "string" && /^#([a-f0-9]{3}|[a-f0-9]{6})$/i.test(color.trim())) {
      let hex = color.trim().slice(1);
      if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
      return "#" + hex.toLowerCase();
    }
    return "#ffcc00";
  }

  // engine parity: packColor rounds alpha*255 half-to-even (ARGB uint32)
  function roundHalfEven(x) {
    const f = Math.floor(x), d = x - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }

  function packColorHex(hex, alpha) {
    let v = hex.replace("#", "");
    if (v.length === 3) v = v.split("").map((c) => c + c).join("");
    const r = parseInt(v.slice(0, 2), 16);
    const g = parseInt(v.slice(2, 4), 16);
    const b = parseInt(v.slice(4, 6), 16);
    const a = Math.min(255, Math.max(0, roundHalfEven(alpha * 255)));
    return (((a << 24) >>> 0) | (r << 16) | (g << 8) | b) >>> 0;
  }

  function applyEditField(mutate) {
    if (editPanelSyncing || !R || R.selected === null) return;
    const el = R.data.elements[R.selected];
    if (!el) return;
    pushUndoSnapshot();
    mutate(el);
    refreshTemplateIndexState();
    refreshSelectionUI();
    updateStats();
    renderCanvas();
  }

  $('editShape').addEventListener('change',()=>applyEditField(el=>{const type=$('editShape').value,w=el.size.width||el.size.rx*2,h=el.size.height||el.size.ry*2;el.type=type;el.shape=type==='ellipse'?'circle':type==='rectangle'?'rect':'triangle';el.primitive_type=el.shape;el.image_asset_ref={ellipse:100002,rectangle:100001,triangle:100003}[type];el.size=type==='ellipse'?{rx:w/2,ry:h/2}:{width:w,height:h};delete el.gaussian;if(type==='triangle')el.triangle_pivot='box';else delete el.triangle_pivot;}));
  $("editX").addEventListener("change", () => applyEditField((el) => { el.center.x = Number($("editX").value) || 0; }));
  $("editY").addEventListener("change", () => applyEditField((el) => { el.center.y = Number($("editY").value) || 0; }));
  $("editSizeA").addEventListener("change", () => applyEditField((el) => {
    const v = Math.max(0.01, Number($("editSizeA").value) || 0.01);
    if (normalizeType(el.type) === "ellipse") el.size.rx = v; else el.size.width = v;
  }));
  $("editSizeB").addEventListener("change", () => applyEditField((el) => {
    const v = Math.max(0.01, Number($("editSizeB").value) || 0.01);
    if (normalizeType(el.type) === "ellipse") el.size.ry = v; else el.size.height = v;
  }));
  $("editRot").addEventListener("change", () => applyEditField((el) => {
    const v = Number($("editRot").value) || 0;
    if (el.rotation && typeof el.rotation === "object") el.rotation.z = v;
    else el.rotation = v;
  }));

  function applyColorAlpha() {
    applyEditField((el) => {
      const hex = $("editColor").value || "#ffcc00";
      const alphaRaw = Number($("editAlpha").value);
      const alpha = Math.min(100, Math.max(0, Number.isFinite(alphaRaw) ? alphaRaw : 100)) / 100;
      el.color = hex;
      el.alpha = alpha;
      el.packed_color = packColorHex(hex, alpha); // GIA export copies this verbatim
    });
  }
  $("editColor").addEventListener("change", applyColorAlpha);
  $("editAlpha").addEventListener("change", applyColorAlpha);

  /* ── transparency cleanup (post-generation, one undo step) ── */

  const CLEANUP_MIN_COVERAGE = 0.15; // mean source alpha under the element
  const CLEANUP_ZERO_AREA = 0.4;     // fraction of area over fully transparent source
  const CLEANUP_MIN_ALPHA = 0.01;    // effectively invisible elements

  /* Source alpha per pixel, lazily read once per job from the original
   * image canvas (only meaningful for transparent outputs). */
  function ensureJobAlpha(job) {
    if (job.srcAlpha !== undefined) return job.srcAlpha;
    const assets = ensureJobAssets(job);
    if (!assets.base) return (job.srcAlpha = null);
    const w = assets.base.width, h = assets.base.height;
    try {
      const d = assets.base.getContext("2d").getImageData(0, 0, w, h).data;
      const a = new Uint8Array(w * h);
      for (let p = 0; p < w * h; p++) a[p] = d[p * 4 + 3];
      job.srcAlpha = a;
    } catch (e) {
      job.srcAlpha = null;
    }
    return job.srcAlpha;
  }

  /* Mean source alpha + fully-transparent fraction under one element
   * (same inside tests as pointInElement, iterated over the bbox). */
  function elementAlphaStats(element, srcAlpha) {
    const w = R.data.image_size.width, h = R.data.image_size.height;
    const type = normalizeType(element.type);
    const center = imagePointToElementCenter(element);
    const rot = -elementRotationRad(element);
    const cosA = Math.cos(rot), sinA = Math.sin(rot);
    let rx, ry;
    if (type === "ellipse") {
      rx = (element.size.rx || (element.size.width || 0) / 2) * R.ppu;
      ry = (element.size.ry || (element.size.height || 0) / 2) * R.ppu;
    } else {
      rx = ((element.size.width || 0) * R.ppu) / 2;
      ry = ((element.size.height || 0) * R.ppu) / 2;
      if (type === "triangle" && !ry) ry = rx * Math.sqrt(3) / 2;
    }
    const ext = Math.max(rx, ry, 0.5) + 1;
    const x0 = Math.max(0, Math.floor(center.x - ext)), x1 = Math.min(w - 1, Math.ceil(center.x + ext));
    const y0 = Math.max(0, Math.floor(center.y - ext)), y1 = Math.min(h - 1, Math.ceil(center.y + ext));
    let count = 0, alphaSum = 0, zero = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx0 = x - center.x, dy0 = y - center.y;
        const dx = dx0 * cosA - dy0 * sinA;
        const dy = dx0 * sinA + dy0 * cosA;
        let inside = false;
        if (type === "ellipse") {
          inside = rx > 0 && ry > 0 && (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1;
        } else if (type === "triangle") {
          const th = ry * 2;
          const shift=element.triangle_pivot==="box"?th/6:0;
          const vs = [[0, -2 * th / 3+shift], [-rx, th / 3+shift], [rx, th / 3+shift]];
          const cr = [];
          for (let i = 0; i < 3; i++) {
            const a = vs[i], b = vs[(i + 1) % 3];
            cr.push((dx - a[0]) * (b[1] - a[1]) - (dy - a[1]) * (b[0] - a[0]));
          }
          inside = cr.every((v) => v >= 0) || cr.every((v) => v <= 0);
        } else {
          inside = Math.abs(dx) <= rx && Math.abs(dy) <= ry;
        }
        if (!inside) continue;
        count++;
        const a = srcAlpha[y * w + x];
        alphaSum += a;
        if (a === 0) zero++;
      }
    }
    return { count, meanAlpha: count ? alphaSum / (count * 255) : 0, zeroFrac: count ? zero / count : 1 };
  }

  $("btnCleanTransparency").addEventListener("click", () => {
    if (!R || $("btnCleanTransparency").disabled) return;
    const srcAlpha = ensureJobAlpha(R.job);
    if (!srcAlpha) { $("cleanupStatus").textContent = t("result.cleanup.none"); return; }
    const elements = R.data.elements;
    const doomed = [];
    elements.forEach((el, idx) => {
      if (isBackgroundElement(el)) return;
      const alpha = Number(el.alpha) || 0;
      if (alpha <= CLEANUP_MIN_ALPHA) { doomed.push(idx); return; }
      const stats = elementAlphaStats(el, srcAlpha);
      if (!stats.count || stats.meanAlpha <= CLEANUP_MIN_COVERAGE || stats.zeroFrac >= CLEANUP_ZERO_AREA) {
        doomed.push(idx);
      }
    });
    if (!doomed.length) {
      $("cleanupStatus").textContent = t("result.cleanup.none");
      return;
    }
    pushUndoSnapshot(); // one undoable step (Ctrl+Z restores everything)
    for (let i = doomed.length - 1; i >= 0; i--) elements.splice(doomed[i], 1);
    R.data.elements_count = elements.length;
    R.selectedSet.clear();
    R.selected = null;
    R.hovered = null;
    refreshSelectionUI();
    updateStats();
    renderCanvas();
    $("cleanupStatus").textContent = t("result.cleanup.done", { n: doomed.length });
  });

  /* ── origin pick tool (replaces the old right-click gesture) ── */

  function setOriginPoint(point) {
    R.origin = { x: point.x, y: point.y };
    markHistoryDirty();
    $("originX").value = point.x.toFixed(1);
    $("originY").value = point.y.toFixed(1);
    if (R.selected !== null && R.data.elements[R.selected]) showDetail(R.data.elements[R.selected], R.selected);
    renderCanvas();
  }

  function disarmOriginPick() {
    originArmed = false;
    $("btnPickOrigin").classList.remove("active");
    canvas.classList.remove("picking");
  }

  $("btnPickOrigin").addEventListener("click", () => {
    if (!R) return;
    originArmed = !originArmed;
    $("btnPickOrigin").classList.toggle("active", originArmed);
    canvas.classList.toggle("picking", originArmed);
  });

  /* ── keyboard: Del/Backspace delete, Ctrl+Z/Y undo/redo, Esc ── */

  document.addEventListener("keydown", (event) => {
    if (activeView !== "result" || !R) return;
    if($("screenSizingDialog").open)return;
    const target = event.target;
    const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" || target.isContentEditable);
    if (event.key === "Escape") {
      if (originArmed) { disarmOriginPick(); return; }
      if (!typing && R.selectedSet.size) {
        R.selectedSet.clear();
        R.selected = null;
        refreshSelectionUI();
        renderCanvas();
      }
      return;
    }
    if (typing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && (event.key === "z" || event.key === "Z")) { event.preventDefault(); doUndo(); return; }
    if (mod && (event.key === "y" || event.key === "Y" || (event.shiftKey && (event.key === "z" || event.key === "Z")))) {
      event.preventDefault(); doRedo(); return;
    }
    if (mod && (event.key === "]" || event.code === "BracketRight")) { event.preventDefault(); stepSelection(1); return; }
    if (mod && (event.key === "[" || event.code === "BracketLeft")) { event.preventDefault(); stepSelection(-1); return; }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteSelection();
    }
  });

  /* ════════════════════ theme toggle ════════════════════ */

  function applyThemeButton() {
    const dark = document.documentElement.dataset.theme !== "light";
    $("themeToggle").textContent = dark ? "🌙" : "☀️"; // icon shows the current theme
  }
  $("themeToggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) { /* storage unavailable */ }
    applyThemeButton();
  });
  applyThemeButton();

  /* ════════════════════ exports ════════════════════ */

  function downloadBlob(blob, name) {
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(blob);
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
  }

  function currentExportBaseName() {
    const rawName = $("exportFileName").value;
    const safeName = String(rawName || "").trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
      .replace(/\s+/g, " ");
    const baseName = safeName.replace(/\.(json|css|svg|png|gia|lua)$/i, "").trim();
    return baseName || (R ? R.job.baseName : "shaper_result");
  }

  function exportFileName(ext) { return `${currentExportBaseName()}.${ext}`; }

  function buildUnscaledJsonExportPayload(data=R.data,context=R,exportBaseName=currentExportBaseName()) {
    const originUnits = { x: context.origin.x / context.ppu, y: -context.origin.y / context.ppu };
    const splatPayload = isSplatData(data);
    return {
      image_name: exportBaseName || null,
      group_name: exportBaseName || null,
      origin: originUnits,
      image_size: data.image_size,
      config: data.config?.engine==="primeval-browser"||data.config?.engine==="splat-browser"||data.config?.partial?{...context.job.config,...data.config}:context.job.config || data.config,
      mask: data.mask || null,
      elements: renderOrderedElements(data).map((element, index) => ({
        id: element.id != null ? element.id : index,
        type: normalizeType(element.type),
        shape: element.shape,
        triangle_pivot: element.triangle_pivot,
        center: element.center,
        relative: {
          x: (data.config?.engine==="primeval-browser"||data.config?.engine==="import-browser")?element.center.x-originUnits.x:+(element.center.x - originUnits.x).toFixed(4),
          y: (data.config?.engine==="primeval-browser"||data.config?.engine==="import-browser")?element.center.y-originUnits.y:+(element.center.y - originUnits.y).toFixed(4),
        },
        size: element.size,
        rotation: element.rotation,
        color: element.color,
        alpha: element.alpha,
        packed_color: element.packed_color,
        image_asset_ref: element.image_asset_ref,
        primitive_type: element.primitive_type,
        image_type: element.image_type,
        type_id: element.type_id,
        element_type_id: element.element_type_id,
        name: element.name,
        // Splat results only: per-splat X/Y scale and the background flag.
        ...(splatPayload ? { scale: element.scale, is_background: element.is_background || undefined } : {}),
      })),
    };
  }

  function exportScale(job=R.job) {
    const ppu=job.result.config?.pixel_per_unit || job.result.config?.primitive_size || 1;
    return ScreenSizing.factor(job.screenSizing,job.result.image_size.width/ppu);
  }
  function rasterExportScale() {
    return R.job.screenSizing ? ScreenSizing.width(R.job.screenSizing,R.data.image_size.width)/R.data.image_size.width : 1;
  }
  function buildJsonExportPayload() { return ScreenSizing.payload(buildUnscaledJsonExportPayload(),exportScale()); }
  const screenSizing=ScreenSizing.create({
    getImage:async()=>{
      if(!R)return null;
      const job=R.job,width=R.data.image_size.width/R.ppu,height=R.data.image_size.height/R.ppu;
      // Splat has no SVG output; show the editor's cached raster instead.
      if(R.data.elements.some(SplatCore.isSplat)){
        const png=await new Promise(resolve=>currentSplatRaster(R.data).toBlob(resolve,'image/png'));
        return R?.job===job&&png?{width,height,png,job}:null;
      }
      let svg=buildSvgExportText();
      if(nativeEditable()&&job.primevalEdited){await ensureNativeEdit(job,R.data);svg=job.nativeEditSvg;}
      if(R?.job!==job)return null;
      return {width,height,svg,job};
    },
    confirm:(setting,info)=>{info.job.screenSizing=setting;},
  });
  $('btnScreenSizing').addEventListener('click',async()=>{
    if(!R)return;
    try {await screenSizing.open(R.job.screenSizing);}catch(error){alert(t('result.export.failed',{error:error.message}));}
  });

  function buildJsonExportText() {
    const payload = buildJsonExportPayload();
    return JSON.stringify(isSplatData(R.data) ? SplatExport.jsonPayload(payload) : payload, null, 2);
  }

  function buildUnscaledCssExportText() {
    const data = R.data;
    const elements = renderOrderedElements(data);
    const lines = [];
    const exportBaseName = currentExportBaseName();
    const imageWidth = data.image_size.width;
    const imageHeight = data.image_size.height;

    lines.push(`/* ${exportBaseName} - CSS Export */`);
    lines.push(`/* Generated by Primitive Shaper */`);
    lines.push(`/* HTML usage:`);
    lines.push(`   <div class="shaper-container"></div>`);
    lines.push(`*/`);
    lines.push(`/* JavaScript usage:`);
    lines.push(`   const container = document.querySelector('.shaper-container');`);
    lines.push(`   for (let i = 0; i < ${elements.length}; i += 1) {`);
    lines.push(`     const node = document.createElement('div');`);
    lines.push(`     node.className = 'shaper-element shaper-e' + i;`);
    lines.push(`     container.appendChild(node);`);
    lines.push(`   }`);
    lines.push(`*/`);
    lines.push(`.shaper-container {`);
    lines.push(`  position: relative;`);
    lines.push(`  width: ${imageWidth}px;`);
    lines.push(`  height: ${imageHeight}px;`);
    lines.push(`  background: ${R.outputHasTransparency ? "transparent" : "#ffffff"};`);
    lines.push(`  overflow: hidden;`);
    lines.push(`}`);
    lines.push(`.shaper-element {`);
    lines.push(`  position: absolute;`);
    lines.push(`  box-sizing: border-box;`);
    lines.push(`}`);

    elements.forEach((element, index) => {
      const center = imagePointToElementCenter(element);
      const type = normalizeType(element.type);
      const angle = -elementRotationZ(element);
      const rawAlpha = Number(element.alpha);
      const alpha = Number.isFinite(rawAlpha) ? Math.max(0, rawAlpha) : 0.5;
      const color = cssSolidColor(element.color);

      let width, height, extraStyle = "", transformOrigin = "50% 50%";
      if (type === "ellipse") {
        width = (element.size.rx || (element.size.width || 0) / 2) * R.ppu * 2;
        height = (element.size.ry || (element.size.height || 0) / 2) * R.ppu * 2;
        extraStyle = "  border-radius: 50%;";
      } else if (type === "triangle") {
        width = (element.size.width || 0) * R.ppu;
        height = (element.size.height || 0) * R.ppu || (width * Math.sqrt(3) / 2);
        extraStyle = "  clip-path: polygon(50% 0%, 0% 100%, 100% 100%);";
        transformOrigin = element.triangle_pivot==="box"?"50% 50%":"50% 66.6667%";
      } else {
        width = (element.size.width || 0) * R.ppu;
        height = (element.size.height || 0) * R.ppu;
      }
      const txPercent = type === "triangle"&&element.triangle_pivot!=="box" ? "-50%, -66.6667%" : "-50%, -50%";

      lines.push(`.shaper-element.shaper-e${index} {`);
      lines.push(`  left: ${center.x.toFixed(2)}px;`);
      lines.push(`  top: ${center.y.toFixed(2)}px;`);
      lines.push(`  width: ${width.toFixed(2)}px;`);
      lines.push(`  height: ${height.toFixed(2)}px;`);
      if (Gaussian.isGaussian(element)) {
        const rgb = [1, 3, 5].map((i) => parseInt(element.color.slice(i, i + 2), 16));
        const stops = Gaussian.stops.map(([r, a]) => `rgba(${rgb.join(",")},${a.toFixed(6)}) ${(r * 100).toFixed(3)}%`);
        lines.push(`  background: radial-gradient(ellipse closest-side, ${stops.join(", ")});`);
      } else lines.push(`  background-color: ${color};`);
      lines.push(`  opacity: ${alpha.toFixed(4)};`);
      lines.push(`  transform: translate(${txPercent}) rotate(${angle.toFixed(2)}deg);`);
      lines.push(`  transform-origin: ${transformOrigin};`);
      lines.push(`  z-index: ${index};`);
      if (extraStyle) lines.push(extraStyle);
      lines.push(`}`);
    });

    return lines.join("\n") + "\n";
  }

  function buildCssExportText() {
    const text=buildUnscaledCssExportText(),scale=rasterExportScale();
    return scale===1?text:text.replace(/(-?\d+(?:\.\d+)?)px/g,(_,value)=>`${Number(value)*scale}px`);
  }

  function buildSvgExportText() {
    if(primevalCurrent())return R.job.result.primeval_svg;
    const data = R.data;
    const elements = renderOrderedElements(data);
    const lines = [];
    const exportBaseName = currentExportBaseName();
    const imageWidth = data.image_size.width;
    const imageHeight = data.image_size.height;

    lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    lines.push(`<!-- ${exportBaseName} - SVG Export -->`);
    lines.push(`<!-- Generated by Primitive Shaper -->`);
    lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}" viewBox="0 0 ${imageWidth} ${imageHeight}">`);
    if (!R.outputHasTransparency) {
      lines.push(`  <rect width="${imageWidth}" height="${imageHeight}" fill="#ffffff" />`);
    }

    elements.forEach((element, index) => {
      const center = imagePointToElementCenter(element);
      const type = normalizeType(element.type);
      const angle = -elementRotationZ(element);
      const rawAlpha = Number(element.alpha);
      const alpha = Number.isFinite(rawAlpha) ? Math.max(0, rawAlpha) : 0.5;
      const color = cssSolidColor(element.color);

      if (type === "ellipse") {
        const rx = (element.size.rx || (element.size.width || 0) / 2) * R.ppu;
        const ry = (element.size.ry || (element.size.height || 0) / 2) * R.ppu;
        if (Gaussian.isGaussian(element)) {
          const id = `gaussian-${index}`;
          lines.push(`  <defs><radialGradient id="${id}">${Gaussian.stops.map(([r, a]) => `<stop offset="${r}" stop-color="${color}" stop-opacity="${a}"/>`).join("")}</radialGradient></defs>`);
          lines.push(`  <ellipse cx="${center.x}" cy="${center.y}" rx="${rx}" ry="${ry}" fill="url(#${id})" opacity="${alpha}" transform="rotate(${angle} ${center.x} ${center.y})" />`);
          return;
        }
        lines.push(`  <ellipse cx="${center.x.toFixed(2)}" cy="${center.y.toFixed(2)}" rx="${rx.toFixed(2)}" ry="${ry.toFixed(2)}" fill="${color}" fill-opacity="${alpha.toFixed(4)}" transform="rotate(${angle.toFixed(2)} ${center.x.toFixed(2)} ${center.y.toFixed(2)})" />`);
        return;
      }
      if (type === "triangle") {
        const width = (element.size.width || 0) * R.ppu;
        const height = (element.size.height || 0) * R.ppu || (width * Math.sqrt(3) / 2);
        const shift=element.triangle_pivot==="box"?height/6:0;
        const x1 = center.x, y1 = center.y - (2 * height / 3)+shift;
        const x2 = center.x - width / 2, y2 = center.y + height / 3+shift;
        const x3 = center.x + width / 2, y3 = y2;
        lines.push(`  <polygon points="${x1.toFixed(2)},${y1.toFixed(2)} ${x2.toFixed(2)},${y2.toFixed(2)} ${x3.toFixed(2)},${y3.toFixed(2)}" fill="${color}" fill-opacity="${alpha.toFixed(4)}" transform="rotate(${angle.toFixed(2)} ${center.x.toFixed(2)} ${center.y.toFixed(2)})" />`);
        return;
      }
      const width = (element.size.width || 0) * R.ppu;
      const height = (element.size.height || 0) * R.ppu;
      const x = center.x - width / 2;
      const y = center.y - height / 2;
      lines.push(`  <rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="${color}" fill-opacity="${alpha.toFixed(4)}" transform="rotate(${angle.toFixed(2)} ${center.x.toFixed(2)} ${center.y.toFixed(2)})" />`);
    });

    lines.push(`</svg>`);
    return lines.join("\n") + "\n";
  }

  /* ─────────────── GIA generation (port of server._convert_result_to_gia_bytes) ─────────────── */

  let templatePromise = null;
  function fetchTemplate(name) {
    return fetch(`assets/${name}`).then((r) => {
      if (!r.ok) throw new Error(`${name} HTTP ${r.status}`);
      return r.arrayBuffer();
    });
  }
  function loadTemplates() {
    if (!templatePromise) {
      templatePromise = Promise.all([
        fetchTemplate("image_template.gia"),
        fetchTemplate("template.gia"),
        fetchTemplate("client_mask_off_template.gia"),
        fetchTemplate("blurred_circle_server.gia"),
      ]).then(([image, decoration, clientImage, serverImage]) => ({
        image: new Uint8Array(image),
        decoration: new Uint8Array(decoration),
        // Image-parent container with the in-game mask toggle off — the
        // shape every Client export takes.
        client: new Uint8Array(clientImage),
        server: new Uint8Array(serverImage),
      })).catch((error) => {
        templatePromise = null;
        throw error;
      });
    }
    return templatePromise;
  }

  /* Exact port of server.py _convert_result_to_gia_bytes glue — lives in
   * gia-export.js so the parity suite can byte-compare it in Node. */
  function convertResultToGiaJson(resultData, cfg, imageName, originX, originY) {
    return GiaExport.convertResultToGiaJson(resultData, cfg, imageName, originX, originY);
  }

  /* Current result → the GIA writer's logical image payload. Both the
   * Server and the Client serializer consume this same object, which is
   * what guarantees identical pixel layout, colours and image IDs. */
  function currentGiaJson(sized=true) {
    const payload = convertResultToGiaJson(
      R.data, R.job.config, currentExportBaseName(), R.origin.x, R.origin.y
    );
    return sized ? ScreenSizing.payload(payload,exportScale()) : payload;
  }

  /* Asset Group export — source-image rectangular mask enabled by default. */
  async function exportGia(classic) {
    if (!R || R.data.animation || isSplatData(R.data)) return;
    try {
      const templates = await loadTemplates();
      const jsonData = currentGiaJson();
      let bytes = GIA.convertJsonToGiaBytes(GiaExport.withAssetGroupMask(jsonData), templates.image, GIA.MODE_IMAGE);
      let name = exportFileName("gia");
      if (classic) {
        bytes = GIA.toClassic(bytes);
        name = `${currentExportBaseName()}_classic.gia`;
      }
      downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), name);
    } catch (error) {
      alert(t("result.export.failed", { error: error && error.message ? error.message : error }));
    }
  }

  async function exportServerGia(classic) {
    if (!R || R.data.animation || isSplatData(R.data)) return;
    try {
      const templates = await loadTemplates();
      let bytes = GIA.convertJsonToGiaBytes(currentGiaJson(), templates.server, GIA.MODE_SERVER_IMAGE);
      if (classic) bytes = GIA.toClassic(bytes);
      downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), `${currentExportBaseName()}_server${classic ? "_classic" : ""}.gia`);
    } catch (error) { alert(t("result.export.failed", { error: error.message || error })); }
  }

  /* Client Control Template export. Every file is structurally validated
   * before it is offered for download — a malformed .gia is never written
   * out silently. */
  function buildClientGiaBytes(jsonData, clientTemplates) {
    const bytes = GIA.convertJsonToGiaBytes(jsonData, clientTemplates, GIA.MODE_CLIENT_IMAGE);
    const scene = GIA.buildImageScene(jsonData);
    const report = GIA.validateClientImage(bytes, {
      groupName: scene.group_name,
      objects: scene.clientObjects,
      container: scene.clientContainer,
    });
    if (!report.ok) throw new Error(report.errors.join("; "));
    if (report.warnings.length) console.warn("[client gia]", report.warnings.join(" "));
    return bytes;
  }

  async function exportClientGia(classic) {
    if (!R || R.data.animation || isSplatData(R.data)) return;
    try {
      const templates = await loadTemplates();
      const jsonData = currentGiaJson();
      let bytes = buildClientGiaBytes(jsonData, templates.client);
      let name = `${currentExportBaseName()}_client.gia`;
      if (classic) {
        bytes = GIA.toClassic(bytes);
        name = `${currentExportBaseName()}_client_classic.gia`;
      }
      downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), name);
    } catch (error) {
      alert(t("result.export.gia.clientFailed", {
        error: error && error.message ? error.message : error,
      }));
    }
  }

  /* ── Image Control Template index for the Lua scripts ──
   * One project-wide value: the result card field (required — the button
   * stays disabled without it) and the batch field (optional) are kept in
   * sync and remembered across sessions. */
  const TEMPLATE_INDEX_KEY = "shaper_lua_template_index";
  function templateIndexFields() { return [$("clientLuaTemplateIndex"), $("batchLuaTemplateIndex")]; }

  function refreshTemplateIndexState() {
    for (const field of templateIndexFields()) {
      const text = field.value.trim();
      field.classList.toggle("is-invalid", text !== "" && LuaExport.parseTemplateIndex(text) === null);
    }

    $("btnExportClientLua").disabled=LuaExport.parseTemplateIndex($("clientLuaTemplateIndex").value)===null;
    $("clientLuaBudgetNote").hidden = compressionLuaFits();
  }

  function syncTemplateIndex(source) {
    for (const field of templateIndexFields()) if (field !== source) field.value = source.value;
    try { localStorage.setItem(TEMPLATE_INDEX_KEY, source.value); } catch (e) { /* storage unavailable */ }
    refreshTemplateIndexState();
  }

  (function initTemplateIndex() {
    let stored = "";
    try { stored = localStorage.getItem(TEMPLATE_INDEX_KEY) || ""; } catch (e) { /* storage unavailable */ }
    for (const field of templateIndexFields()) {
      field.value = stored;
      field.addEventListener("input", () => syncTemplateIndex(field));
    }
    refreshTemplateIndexState();
  })();

  /* Client Lua export: one self-contained script — PrimitiveImage runtime
   * library + the Export JSON payload as a data table (port of the community
   * primitive_shaper_to_lua.py converter) + OnStart/OnDestroy hooks. */
  /* Lua options for an animation: Pixel-perfect sets LOAD_SPEED, others may be Compact. */
  function animationLuaOptions(data,compactInput,speedInput){
    return isPixelConfig(data.config)?{loadSpeed:Number(speedInput.value)}:{compact:compactInput.checked};
  }
  async function exportClientLua() {
    if (!R) return;
    if(R.data.animation&&isPixelConfig(R.data.config)&&!$("clientAnimationLoadSpeed").reportValidity())return;
    const imageTemplateIndex = LuaExport.parseTemplateIndex($("clientLuaTemplateIndex").value);
    if(imageTemplateIndex===null)return;
    const name=currentExportBaseName();$("btnExportClientLua").disabled=true;
    try {
      const text = isSplatData(R.data) ? SplatExport.buildLuaScript(buildJsonExportPayload(), { imageTemplateIndex }) : R.data.animation ? await AnimationLua.buildAsync(R.data.animation,{imageTemplateIndex,...animationLuaOptions(R.data,$("clientAnimationCompact"),$("clientAnimationLoadSpeed")),width:ScreenSizing.width(R.job.screenSizing,R.data.image_size.width/R.ppu)}) : LuaExport.buildStandaloneLuaScript(buildJsonExportPayload(), { imageTemplateIndex });
      downloadBlob(new Blob([text], { type: "text/x-lua" }), `${name}_client.lua`);
    } catch (error) {
      alert(t("result.export.gia.clientFailed", {
        error: error && error.message ? error.message : error,
      }));
    } finally { $("btnExportClientLua").disabled=false; }
  }

  /* Every Client export has a parent image, so the mask toggle is always
   * meaningful — it previews what the player sees after switching the mask
   * on in game. */
  function updateClientGiaNote() {
    const row = $("clientMaskPreviewRow");
    if (!row) return;
    row.hidden = !R;
  }

  /* The parent image's rect exactly as the Client .gia carries it, in
   * image pixels. Derived from the same logical model the exporter uses,
   * so the preview cannot drift from the file. */
  function currentClientMaskRect() {
    if (!R) return null;
    let scene;
    try { scene = GIA.buildImageScene(currentGiaJson(false)); } catch (e) { return null; }
    const container = scene.clientContainer;
    if (!container || !(container.size_x > 0 && container.size_y > 0)) return null;
    const ppu = R.ppu || 1;
    // Logical units → image pixels, undoing gia-export's origin shift.
    return {
      cx: container.offset_x * ppu + R.origin.x,
      cy: R.origin.y - container.offset_y * ppu,
      width: container.size_x * ppu,
      height: container.size_y * ppu,
      shapeType: 1,
    };
  }

  /* ── structural diff / debug mode ───────────────────────────────────
   * Browser-side twin of `node tools/gia-diff.js`. From the console:
   *   await GiaDebug.compare()   → {server, client, differences, validation}
   *   await GiaDebug.bytes()     → {server, client} Uint8Arrays
   * Decodes both outputs into the same model so hierarchy, names, control
   * type, image IDs, transforms, parent IDs, GUIDs, component slot/type
   * numbers and record counts can be compared without hex diffing. */
  window.GiaDebug = {
    async bytes() {
      if (!R) throw new Error("no result open");
      const templates = await loadTemplates();
      const jsonData = currentGiaJson();
      return {
        json: jsonData,
        server: GIA.convertJsonToGiaBytes(GiaExport.withAssetGroupMask(jsonData), templates.image, GIA.MODE_IMAGE),
        client: GIA.convertJsonToGiaBytes(jsonData, templates.client, GIA.MODE_CLIENT_IMAGE),
      };
    },
    async compare() {
      const { json, server, client } = await this.bytes();
      const s = GIA.describeGia(server);
      const c = GIA.describeGia(client);
      const slots = (o) => o.components.map((x) => `${x.slot}/${x.type}`).join(" ");
      const differences = {
        templateKind: [s.templateKind, c.templateKind],
        containerClass: [s.containerClass, c.containerClass],
        containerName: [s.container.resourceName, c.container.resourceName],
        containerComponents: [slots(s.container), slots(c.container)],
        childComponents: [
          s.children[0] ? slots(s.children[0]) : null,
          c.children[0] ? slots(c.children[0]) : null,
        ],
        recordCounts: [s.children.length, c.children.length],
        editorVersion: [s.version, c.version],
        transformPlatformTag: [
          s.children[0] ? s.children[0].transform.platformDiscriminator : null,
          c.children[0] ? c.children[0].transform.platformDiscriminator : null,
        ],
        parentImage: [
          s.container.imageAssetRef !== null ? `image ${s.container.imageAssetRef}` : "none",
          c.container.imageAssetRef !== null ? `image ${c.container.imageAssetRef}` : "none",
        ],
        maskMechanism: [
          s.container.mask
            ? `mask-settings component, enabled=${s.container.mask.enabled}`
            : "none",
          c.container.isMask
            ? "parent image clips children (toggle ON)"
            : "parent image present, mask toggle OFF (player toggles in game)",
        ],
      };
      const scene = GIA.buildImageScene(json);
      const pair = (m) => {
        const byName = Object.create(null);
        for (const o of m.children) byName[o.componentName] = o;
        return byName;
      };
      const S = pair(s);
      const C = pair(c);
      // Only the *content* of the transform has to match, and it has to
      // match in ABSOLUTE terms: the platform discriminator beside it is a
      // template-format tag (server 9, client 23), and a Client mask moves
      // the container to the mask centre while compensating every child,
      // so raw child offsets differ by design. Sibling indices are
      // MIRRORED, because the two formats composite in opposite
      // directions.
      const absOffset = (model, child) => {
        const ct = model.container && model.container.transform;
        return {
          x: child.transform.offset.x + (ct ? ct.offset.x : 0),
          y: child.transform.offset.y + (ct ? ct.offset.y : 0),
        };
      };
      const shape = (t) => t && JSON.stringify([t.size, t.pivot, t.rotationZ, t.anchorMin, t.anchorMax, t.scale]);
      const n = s.children.length;
      const contentMismatches = [];
      for (const k of Object.keys(S)) {
        const a = S[k];
        const b = C[k];
        if (!b) { contentMismatches.push(`${k}: missing from client`); continue; }
        if (a.imageAssetRef !== b.imageAssetRef) contentMismatches.push(`${k}: image ID`);
        if ((a.packedColor >>> 0) !== (b.packedColor >>> 0)) contentMismatches.push(`${k}: colour`);
        if (a.index + b.index !== n + 3) contentMismatches.push(`${k}: index not mirrored`);
        const sa = absOffset(s, a);
        const ca = absOffset(c, b);
        if (Math.abs(sa.x - ca.x) > 1e-4 || Math.abs(sa.y - ca.y) > 1e-4)
          contentMismatches.push(`${k}: absolute position`);
        if (shape(a.transform) !== shape(b.transform)) contentMismatches.push(`${k}: size/rotation`);
      }
      const out = {
        server: s,
        client: c,
        differences,
        contentMismatches,
        maskRelationships: {
          server: s.maskRelationships,
          client: c.maskRelationships,
        },
        validation: GIA.validateClientImage(client, {
          groupName: scene.group_name,
          objects: scene.clientObjects,
          container: scene.clientContainer,
        }),
      };
      console.table(differences);
      for (const rel of c.maskRelationships) {
        console.log(
          `mask: "${rel.maskName}" (image ${rel.maskImageAssetRef}, graphic ` +
            `${rel.maskGraphicVisible ? "visible" : "hidden"}) clips ` +
            `${rel.content.length} child object(s) via ${rel.via}`
        );
      }
      console.log(
        contentMismatches.length
          ? `${contentMismatches.length} content mismatches`
          : `content parity: ${Object.keys(S).length}/${Object.keys(S).length} objects identical`
      );
      return out;
    },
    async download() {
      const { server, client } = await this.bytes();
      const base = currentExportBaseName();
      downloadBlob(new Blob([server], { type: "application/octet-stream" }), `${base}_debug_server.gia`);
      downloadBlob(new Blob([client], { type: "application/octet-stream" }), `${base}_debug_client.gia`);
    },
  };

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "readonly");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      if (!document.execCommand("copy")) throw new Error("copy command failed");
      return true;
    } finally {
      textarea.remove();
    }
  }

  function setTemporaryButtonState(button, text, className) {
    const originalText = button.dataset.originalText || button.textContent;
    button.dataset.originalText = originalText;
    button.textContent = text;
    if (className) button.classList.add(className);
    window.setTimeout(() => {
      button.textContent = t("result.export.copy");
      if (className) button.classList.remove(className);
    }, 1200);
  }

  let jsonExportController=null;
  async function exportAnimationJSON(separate){
    if(!R?.data.animation||jsonExportController)return;
    const context={...R,data:{...R.data},origin:{...R.origin}},animation=context.data.animation,scale=exportScale(context.job),base=currentExportBaseName();
    const controller=new AbortController();jsonExportController=controller;
    const button=$(separate?"btnExportFramesJSON":"btnExportJSON");
    $("btnExportJSON").disabled=true;$("btnExportFramesJSON").disabled=true;$("btnCancelAnimationJSON").hidden=false;
    const framePayload=(index,name)=>ScreenSizing.payload(buildUnscaledJsonExportPayload({...context.data,elements:AnimationCore.elements(animation,index,Number(context.data.config.image_scale)||1)},context,name),scale);
    const options={signal:controller.signal,onProgress:frame=>{button.textContent=t('animation.exportingJSON',{frame,total:animation.frames.length});}};
    try{
      let blob,name;
      if(separate){
        const encoder=new TextEncoder(),digits=Math.max(4,String(animation.frames.length).length);
        async function* files(){for(let i=0;i<animation.frames.length;i++){controller.signal.throwIfAborted();const stem=`${base}_frame_${String(i+1).padStart(digits,'0')}`;yield {name:stem+'.json',data:encoder.encode(JSON.stringify(framePayload(i,stem),null,2))};}}
        blob=await MiniZip.buildAsync(files(),options);name=base+'_frames.zip';
      }else{
        blob=await AnimationJson.blob(animation,framePayload(0,base),(Number(context.data.config.image_scale)||1)*scale,options);name=base+'.json';
      }
      controller.signal.throwIfAborted();downloadBlob(blob,name);
    }catch(error){if(error.name!=='AbortError')alert(t('result.export.failed',{error:error.message||error}));}
    finally{
      jsonExportController=null;$("btnExportJSON").disabled=false;$("btnExportFramesJSON").disabled=false;$("btnCancelAnimationJSON").hidden=true;
      const label=R?.data.animation?'animation.videoJSON':'result.export.json';$("btnExportJSON").dataset.i18n=label;$("btnExportJSON").textContent=t(label);$("btnExportFramesJSON").textContent=t('animation.framesJSON');
    }
  }
  $("btnCancelAnimationJSON").addEventListener("click",()=>jsonExportController?.abort());
  $("btnExportFramesJSON").addEventListener("click",()=>exportAnimationJSON(true));
  $("btnExportJSON").addEventListener("click", () => {
    if (!R) return;
    if(R.data.animation){exportAnimationJSON(false);return;}
    try {
      downloadBlob(new Blob([buildJsonExportText()], { type: "application/json" }), exportFileName("json"));
    } catch (error) {
      alert(t("result.export.failed", { error }));
    }
  });
  $("btnExportCSS").addEventListener("click", () => {
    if (!R || R.data.animation || isSplatData(R.data)) return;
    try {
      downloadBlob(new Blob([buildCssExportText()], { type: "text/css" }), exportFileName("css"));
    } catch (error) {
      alert(t("result.export.failed", { error }));
    }
  });
  $("btnExportSVG").addEventListener("click", async () => {
    if(R?.data.animation||isSplatData(R?.data))return;
    if(nativeEditable()&&R.job.primevalEdited){try{await ensureNativeEdit(R.job,R.data);downloadBlob(new Blob([ScreenSizing.svg(R.job.nativeEditSvg,rasterExportScale())],{type:"image/svg+xml"}),exportFileName("svg"));}catch(error){alert(t("result.export.failed",{error:error.message}));}return;}
    if (!R) return;
    try {
      downloadBlob(new Blob([ScreenSizing.svg(buildSvgExportText(),rasterExportScale())], { type: "image/svg+xml" }), exportFileName("svg"));
    } catch (error) {
      alert(t("result.export.failed", { error }));
    }
  });
  $("btnExportPNG").addEventListener("click", async () => {
    if(R?.data.animation||isSplatData(R?.data))return;
    if(R?.job.screenSizing){
      try {
        let svg=buildSvgExportText();
        if(nativeEditable()&&R.job.primevalEdited){await ensureNativeEdit(R.job,R.data);svg=R.job.nativeEditSvg;}
        const scale=rasterExportScale(),w=Math.max(1,Math.round(R.data.image_size.width*scale)),h=Math.max(1,Math.round(R.data.image_size.height*scale));
        const url=URL.createObjectURL(new Blob([ScreenSizing.svg(svg,scale)],{type:'image/svg+xml'}));
        try {
          const image=new Image();image.src=url;await image.decode();
          const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
          const ctx=canvas.getContext('2d');if(!ctx)throw Error('PNG');ctx.drawImage(image,0,0,w,h);
          const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
          if(!blob)throw Error('PNG');downloadBlob(blob,exportFileName('png'));
        }finally{URL.revokeObjectURL(url);}
      }catch(error){alert(t('result.export.failed',{error:error.message}));}return;
    }
    if(nativeEditable()&&R.job.primevalEdited){try{await ensureNativeEdit(R.job,R.data);downloadBlob(new Blob([R.job.nativeEditPng],{type:"image/png"}),exportFileName("png"));}catch(error){alert(t("result.export.failed",{error:error.message}));}return;}
    if (!R) return;
    if(primevalCurrent()){
      downloadBlob(new Blob([R.job.result.primeval_png],{type:"image/png"}),exportFileName("png"));return;
    }
    // Export the full fitted render (original behavior), independent of the
    // current zoom/pan viewport.
    const fit = computeFit();
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = Math.round(R.data.image_size.width * fit);
    exportCanvas.height = Math.round(R.data.image_size.height * fit);
    const exportCtx = exportCanvas.getContext("2d");
    drawScene(exportCtx, fit, 0, 0);
    exportCanvas.toBlob((blob) => {
      if (!blob) { alert(t("result.export.failed", { error: "PNG" })); return; }
      downloadBlob(blob, exportFileName("png"));
    }, "image/png");
  });
  $("btnCopyJSON").addEventListener("click", async () => {
    if (!R || R.data.animation) return;
    try {
      await copyTextToClipboard(buildJsonExportText());
      setTemporaryButtonState($("btnCopyJSON"), t("result.export.copied"), "is-success");
    } catch (error) {
      alert(t("result.copy.failed", { error }));
    }
  });
  $("btnCopyCSS").addEventListener("click", async () => {
    if (!R || R.data.animation || isSplatData(R.data)) return;
    try {
      await copyTextToClipboard(buildCssExportText());
      setTemporaryButtonState($("btnCopyCSS"), t("result.export.copied"), "is-success");
    } catch (error) {
      alert(t("result.copy.failed", { error }));
    }
  });
  $("btnExportGIAOverlimit").addEventListener("click", () => exportGia(false));
  $("btnExportGIAClassic").addEventListener("click", () => exportGia(true));
  $("btnExportServerGIAOverlimit").addEventListener("click", () => exportServerGia(false));
  $("btnExportServerGIAClassic").addEventListener("click", () => exportServerGia(true));
  $("btnExportClientGIAOverlimit").addEventListener("click", () => exportClientGia(false));
  $("btnExportClientGIAClassic").addEventListener("click", () => exportClientGia(true));
  $("btnExportClientLua").addEventListener("click", exportClientLua);

  /* ─────────────── download all (ZIP) ─────────────── */

  $("btnDownloadAll").addEventListener("click", async () => {
    if($("btnDownloadAll").disabled)return;
    if(!$("batchAnimationLoadSpeedField").hidden&&!$("batchAnimationLoadSpeed").reportValidity())return;
    const doneJobs = jobs.filter((job) => ["done","paused"].includes(job.status) && job.result);
    if (!doneJobs.length) {
      alert(t("batch.downloadAllNothing"));
      return;
    }
    try {
      $("btnDownloadAll").disabled=true;
      const templates = doneJobs.some(job=>!job.result.animation&&!isSplatData(job.result))?await loadTemplates():null;
      // Optional: null keeps the TODO placeholder in every Lua script.
      const imageTemplateIndex = LuaExport.parseTemplateIndex($("batchLuaTemplateIndex").value);
      const files = [];
      const usedNames = new Set();
      const uniqueName = (base, ext) => {
        let name = `${base}.${ext}`;
        let counter = 2;
        while (usedNames.has(name)) name = `${base}_${counter++}.${ext}`;
        usedNames.add(name);
        return name;
      };
      const encoder = new TextEncoder();
      for (const job of doneJobs) {
        const data = job.result;
        if(data.animation){files.push({name:uniqueName(`${job.baseName}_client`,"lua"),data:encoder.encode(await AnimationLua.buildAsync(data.animation,{imageTemplateIndex,...animationLuaOptions(data,$("batchAnimationCompact"),$("batchAnimationLoadSpeed")),width:ScreenSizing.width(job.screenSizing,data.image_size.width/((data.config&&data.config.pixel_per_unit)||1))}))});continue;}
        if(isSplatData(data)){
          // Splat results: JSON (with mw_splat's fields) and the Lua script only.
          const unit=(data.config&&data.config.pixel_per_unit)||1;
          const payload=ScreenSizing.payload({image_name:job.baseName,group_name:job.baseName,origin:{x:data.image_center.x/unit,y:-data.image_center.y/unit},
            image_size:data.image_size,config:{...job.config,...data.config},mask:data.mask||null,elements:data.elements},exportScale(job));
          files.push({name:uniqueName(job.baseName,"json"),data:encoder.encode(JSON.stringify(SplatExport.jsonPayload(payload),null,2))});
          files.push({name:uniqueName(`${job.baseName}_client`,"lua"),data:encoder.encode(SplatExport.buildLuaScript(payload,{imageTemplateIndex}))});
          continue;
        }
        const origin = { x: data.image_center.x, y: data.image_center.y };
        const jsonData = ScreenSizing.payload(convertResultToGiaJson(data, job.config, job.baseName, origin.x, origin.y),exportScale(job));
        const giaBytes = GIA.convertJsonToGiaBytes(GiaExport.withAssetGroupMask(jsonData), templates.image, GIA.MODE_IMAGE);
        files.push({ name: uniqueName(job.baseName, "gia"), data: giaBytes });
        files.push({ name: uniqueName(`${job.baseName}_server`, "gia"),
          data: GIA.convertJsonToGiaBytes(jsonData, templates.server, GIA.MODE_SERVER_IMAGE) });
        // Same image, same IDs, Client Control Template structure.
        files.push({
          name: uniqueName(`${job.baseName}_client`, "gia"),
          data: buildClientGiaBytes(jsonData, templates.client),
        });

        // include the JSON payload alongside
        const originUnits = {
          x: origin.x / ((data.config && data.config.pixel_per_unit) || 1),
          y: -origin.y / ((data.config && data.config.pixel_per_unit) || 1),
        };
        let payload = {
          image_name: job.baseName,
          group_name: job.baseName,
          origin: originUnits,
          image_size: data.image_size,
          config: data.config?.partial?{...job.config,...data.config}:job.config,
          mask: data.mask || null,
          elements: data.elements,
        };
        payload=ScreenSizing.payload(payload,exportScale(job));
        files.push({ name: uniqueName(job.baseName, "json"), data: encoder.encode(JSON.stringify(payload, null, 2)) });
        // ... and the same payload as the self-contained Client Lua script
        files.push({
          name: uniqueName(`${job.baseName}_client`, "lua"),
          data: encoder.encode(LuaExport.buildStandaloneLuaScript(payload, { imageTemplateIndex })),
        });
      }
      downloadBlob(MiniZip.build(files), "shaper_results.zip");
    } catch (error) {
      alert(t("result.export.failed", { error: error && error.message ? error.message : error }));
    } finally { $("btnDownloadAll").disabled=false; }
  });

  /* ════════════════════ GIA mode conversion tool ════════════════════ */

  let classicFile = null;
  const classicDropZone = $("classicDropZone");
  const classicGiaInput = $("classicGiaInput");

  function classicDirection() {
    return $("dirClassicToOver").checked ? "classic_to_overlimit" : "overlimit_to_classic";
  }

  function updateClassicToolUi() {
    const toClassic = classicDirection() === "overlimit_to_classic";
    $("classicUploadTitle").textContent = t(toClassic ? "gia.upload.overlimit" : "gia.upload.classic");
    $("classicDropText").textContent = t(toClassic ? "gia.drop.overlimit" : "gia.drop.classic");
    $("classicHint").textContent = t(toClassic ? "gia.hint.toClassic" : "gia.hint.toOverlimit");
    $("classicToolTitle").textContent = t(toClassic ? "gia.title.toClassic" : "gia.title.toOverlimit");
    $("classicToolDesc").textContent = t(toClassic ? "gia.desc.toClassic" : "gia.desc.toOverlimit");
    $("btnConvertClassicGia").textContent = t(toClassic ? "gia.button.toClassic" : "gia.button.toOverlimit");
    const steps = $("classicSteps");
    const prefix = toClassic ? "gia.steps.toClassic." : "gia.steps.toOverlimit.";
    steps.innerHTML = "";
    for (let i = 1; i <= 3; i++) {
      const li = document.createElement("li");
      li.textContent = t(prefix + i);
      steps.appendChild(li);
    }
    if (classicFile) {
      $("classicGiaReady").textContent = t(
        toClassic ? "gia.selectedMode.overlimit" : "gia.selectedMode.classic",
        { size: (classicFile.size / 1024).toFixed(1) }
      );
    }
  }

  $("dirOverToClassic").addEventListener("change", updateClassicToolUi);
  $("dirClassicToOver").addEventListener("change", updateClassicToolUi);
  I18N.onChange(updateClassicToolUi);

  function attachClassicGia(file) {
    if (!file) return;
    if (!(file.name || "").toLowerCase().endsWith(".gia")) {
      alert(t("gia.invalidFile"));
      return;
    }
    classicFile = file;
    $("classicGiaName").textContent = file.name;
    $("classicGiaReady").hidden = false;
    classicDropZone.classList.add("ready");
    updateClassicToolUi();
  }

  classicDropZone.addEventListener("click", () => classicGiaInput.click());
  classicGiaInput.addEventListener("change", () => {
    if (classicGiaInput.files && classicGiaInput.files[0]) attachClassicGia(classicGiaInput.files[0]);
    classicGiaInput.value = "";
  });
  classicDropZone.addEventListener("dragover", (event) => { event.preventDefault(); classicDropZone.classList.add("drag-over"); });
  classicDropZone.addEventListener("dragleave", (event) => { event.preventDefault(); classicDropZone.classList.remove("drag-over"); });
  classicDropZone.addEventListener("drop", (event) => {
    if(Array.from(event.dataTransfer?.files||[]).some(file=>AnimationUI.isFile(file)||file.type.startsWith('image/')||/\.(json|css|svg|a?png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)))return;
    event.preventDefault();
    classicDropZone.classList.remove("drag-over");
    if (event.dataTransfer.files && event.dataTransfer.files[0]) attachClassicGia(event.dataTransfer.files[0]);
  });

  $("btnConvertClassicGia").addEventListener("click", async () => {
    const direction = classicDirection();
    if (!classicFile) {
      alert(t("gia.needFile", { mode: t(direction === "classic_to_overlimit" ? "gia.upload.classic" : "gia.upload.overlimit") }));
      return;
    }
    const button = $("btnConvertClassicGia");
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = t("gia.converting");
    try {
      const bytes = new Uint8Array(await classicFile.arrayBuffer());
      let outBytes, suffix;
      if (direction === "classic_to_overlimit") {
        outBytes = GIA.toOverlimit(bytes);
        suffix = "_overlimit";
      } else {
        outBytes = GIA.toClassic(bytes);
        suffix = "_classic";
      }
      const baseName = classicFile.name.replace(/\.gia$/i, "");
      downloadBlob(new Blob([outBytes], { type: "application/octet-stream" }), `${baseName}${suffix}.gia`);
    } catch (error) {
      alert(t("gia.convertFailed", { error: error && error.message ? error.message : error }));
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  /* ════════════════════ History (js/history.js) ════════════════════
   * Every finished fitting job is saved in this browser: source file, all
   * settings (the job config), the full result and editor state (edited
   * shapes, origin, export name). Opening an entry restores it as a finished
   * job; later edits update the same entry. Imported JSON/CSS/SVG is not saved. */
  const historyThumbUrls = [];
  let historyTimer = 0, historyPersistAsked = false, historyRenderToken = 0;
  const historyEligible = (job) => Boolean(job && ["done", "paused"].includes(job.status) && job.result && !job.historyDeleted && job.result.config?.engine !== "import-browser");
  function setHistoryStatus(text) { $("historyStatus").textContent = text; $("historyStatus").hidden = !text; }
  function markHistoryDirty() {
    if (!R || !R.job.historyId || R.job.historyDeleted) return;
    R.job.historyDirty = true;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => { if (R && R.job.historyDirty) saveHistory(R.job); }, 1000);
  }
  ["originX", "originY", "exportFileName"].forEach((id) => $(id).addEventListener("input", markHistoryDirty));
  $("btnResetOrigin").addEventListener("click", markHistoryDirty);
  window.addEventListener("pagehide", () => { if (R && R.job.historyDirty) saveHistory(R.job); });

  const HISTORY_THUMB = 112;
  async function historyThumb(job) {
    const result = job.result, { width, height } = result.image_size || { width: 1, height: 1 };
    const scale = Math.min(1, HISTORY_THUMB / Math.max(width, height));
    const thumb = document.createElement("canvas");
    thumb.width = Math.max(1, Math.round(width * scale)); thumb.height = Math.max(1, Math.round(height * scale));
    const g = thumb.getContext("2d");
    const edited = result.primeval_png ? job.primevalEdited : Boolean(job.editUndo && job.editUndo.length);
    if (R && R.job === job && !result.animation && (edited || !result.primeval_png)) {
      // The shown result: draw its current shapes, as the Fitted result thumbnail does.
      thumbRendering = true;
      try { drawScene(g, scale, 0, 0); } finally { thumbRendering = false; }
    } else {
      let source = null;
      try {
        const pixels = result.preview_rgba;
        if (result.primeval_png && !edited) source = await createImageBitmap(new Blob([result.primeval_png], { type: "image/png" }));
        else if (pixels && !result.animation) source = await createImageBitmap(new ImageData(new Uint8ClampedArray(pixels.buffer || pixels, pixels.byteOffset || 0, width * height * 4), width, height));
        else if (job.posterBlob) source = await createImageBitmap(job.posterBlob);
        else source = await createImageBitmap(job.file);
      } catch (error) { source = null; }
      if (source) { g.drawImage(source, 0, 0, thumb.width, thumb.height); source.close?.(); }
    }
    return new Promise((resolve) => thumb.toBlob(resolve, "image/png"));
  }

  function saveHistory(job) {
    if (!historyEligible(job)) return Promise.resolve();
    job.historyId ||= crypto.randomUUID ? crypto.randomUUID() : `h${Date.now()}${Math.random().toString(36).slice(2)}`;
    job.historyCreated ||= Date.now();
    job.historyDirty = false;
    // Editor state is read now, while this result is still the shown one.
    if (R && R.job === job) { job.savedOrigin = { x: R.origin.x, y: R.origin.y }; job.exportName = $("exportFileName").value; }
    const id = job.historyId;
    const run = async () => {
      if (!historyEligible(job)) return;
      const config = job.config, result = job.result;
      const entry = {
        name: job.name, method: config.fit_method || "primeval", mode: config.mode || result.mode || "fill",
        turbo: Boolean(config.primeval_turbo), animated: Boolean(result.animation), count: result.elements ? visibleElements(result).length : 0,
        created: job.historyCreated, updated: Date.now(), thumb: await historyThumb(job),
      };
      await JobHistory.save(id, entry, {
        created: job.historyCreated, status: job.status, file: job.file, name: job.name, baseName: job.baseName, exportName: job.exportName ?? null,
        config, result, origin: job.savedOrigin || null, poster: job.posterBlob || null,
        primevalOriginalElements: job.primevalOriginalElements ?? null, primevalEdited: Boolean(job.primevalEdited),
      });
      if (!historyPersistAsked) { historyPersistAsked = true; JobHistory.persist(); }
    };
    job.historySaving = (job.historySaving || Promise.resolve()).then(run).then(
      () => { setHistoryStatus(""); renderHistory(); },
      (error) => { console.error("History save failed", error); setHistoryStatus(t("history.saveFailed")); });
    return job.historySaving;
  }

  async function openHistory(id) {
    const open = jobs.find((job) => job.historyId === id && ["done", "paused"].includes(job.status) && !job.historyDeleted);
    if (open) { showResult(open); return; }
    let row = null;
    try { row = await JobHistory.load(id); } catch (error) { console.error("History open failed", error); }
    if (!row) { setHistoryStatus(t("history.openFailed")); renderHistory(); return; }
    setHistoryStatus("");
    const poster = row.poster ? URL.createObjectURL(row.poster) : null;
    const job = createJob(row.file, poster && !AnimationMedia.imageType(row.file) ? poster : URL.createObjectURL(row.file), row.config);
    Object.assign(job, {
      name: row.name, baseName: row.baseName, result: row.result, status: row.status === "paused" ? "paused" : "done", progress: 1, progressTotal: 1,
      historyId: id, historyCreated: row.created, savedOrigin: row.origin || null, posterBlob: row.poster || null,
    });
    if (row.exportName != null) job.exportName = row.exportName;
    if (poster) job.previewUrl = poster;
    if (row.primevalOriginalElements != null) { job.primevalOriginalElements = row.primevalOriginalElements; job.primevalEdited = row.primevalEdited; }
    jobs.push(job);
    renderJobs();
    showResult(job);
  }

  async function removeHistory(ids) {
    for (const job of jobs) if (ids === null || ids.includes(job.historyId)) { job.historyDeleted = true; job.historyDirty = false; }
    // Let a save in progress finish first so it cannot bring the entry back.
    await Promise.all(jobs.map((job) => job.historySaving).filter(Boolean));
    try {
      if (ids === null) await JobHistory.clear(); else await Promise.all(ids.map((id) => JobHistory.remove(id)));
      setHistoryStatus("");
    } catch (error) { console.error("History delete failed", error); setHistoryStatus(t("history.deleteFailed")); }
    renderHistory();
  }
  $("btnHistoryClear").addEventListener("click", () => { if (confirm(t("history.clearConfirm"))) removeHistory(null); });

  function historyMethodLabel(entry) {
    const label = entry.mode === "outline" ? t("result.mode.outline")
      : entry.method === "primeval" ? `${t("fitting.primitives")} · ${entry.turbo ? t("fitting.turbo") : t("fitting.maximumDetail")}`
      : ({ splat: "Splat", pixel: t("pixel.method"), gaussian: "GaussianImage", legacy: t("fitting.legacy"), compression: t("compression.name") })[entry.method] || entry.method;
    return entry.animated ? `${t("animation.title")} · ${label}` : label;
  }
  function formatBytes(bytes) {
    const mb = bytes >= 1048576;
    return new Intl.NumberFormat(I18N.lang, { style: "unit", unit: mb ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(mb ? bytes / 1048576 : Math.max(1, bytes / 1024));
  }
  async function renderHistory() {
    const token = ++historyRenderToken;
    let rows;
    try { rows = await JobHistory.list(); }
    catch (error) {
      if (token !== historyRenderToken) return;
      $("historyList").replaceChildren(); $("historyEmpty").hidden = true; $("historyTotal").hidden = true; $("btnHistoryClear").hidden = true;
      setHistoryStatus(t("history.unavailable"));
      return;
    }
    if (token !== historyRenderToken) return;
    historyThumbUrls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    const date = new Intl.DateTimeFormat(I18N.lang, { dateStyle: "medium", timeStyle: "short" });
    $("historyList").replaceChildren(...rows.map((entry) => {
      const item = document.createElement("li");
      item.className = "history-item";
      const open = document.createElement("button");
      open.type = "button"; open.className = "history-open"; open.title = t("history.open");
      const img = document.createElement("img");
      img.className = "history-thumb"; img.alt = "";
      img.classList.toggle("pixelated", entry.method === "pixel");
      if (entry.thumb) { const url = URL.createObjectURL(entry.thumb); historyThumbUrls.push(url); img.src = url; }
      const text = document.createElement("span");
      text.className = "history-text";
      const name = document.createElement("strong");
      name.textContent = entry.name; name.title = entry.name;
      const meta = document.createElement("small");
      meta.textContent = `${historyMethodLabel(entry)} · ${t("history.shapes", { n: entry.count })}`;
      const when = document.createElement("small");
      when.textContent = `${date.format(entry.created)} · ${formatBytes(entry.bytes || 0)}`;
      text.append(name, meta, when);
      open.append(img, text);
      open.addEventListener("click", () => openHistory(entry.id));
      const remove = document.createElement("button");
      remove.type = "button"; remove.className = "history-remove"; remove.textContent = "×";
      remove.title = t("history.remove"); remove.setAttribute("aria-label", t("history.remove"));
      remove.addEventListener("click", () => removeHistory([entry.id]));
      item.append(open, remove);
      return item;
    }));
    $("historyEmpty").hidden = rows.length > 0;
    $("btnHistoryClear").hidden = !rows.length;
    $("historyTotal").hidden = !rows.length;
    $("historyTotal").textContent = t("history.total", { size: formatBytes(rows.reduce((sum, entry) => sum + (entry.bytes || 0), 0)) });
  }
  I18N.onChange(() => renderHistory());

  /* ════════════════════ init ════════════════════ */

  setMode("fill");
  setView("upload");
  updateClassicToolUi();
  renderJobs();
  renderHistory();
})();
