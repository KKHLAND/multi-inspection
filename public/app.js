import * as pdfjsLib from "/vendor/pdf.min.mjs";
import { parseSaenggibu, inspectText } from "/parser.js";
import { runRules, runClassRules, inspectEntries, parseCustomTerms, studentByteStats, neisBytes, areaByteLimit, DEFAULT_TERMS, LEVELS, INSPECT_AREAS } from "/inspect-rules.js";
import { makeOcr } from "/ocr.js";
import { recordCount, recordToJSON, jsonToRecord, recordToMarkdown, markdownToRecord, recordToWorkbook, workbookToEntries, mergeRecords } from "/formats.js";
import { resolveStudentId, allocateStudentLabel, toSafeFileId, compareStudentLabels, cleanManualNumber } from "/student-id.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";

// 엑셀 처리(SheetJS)는 엑셀 파일을 다룰 때만 불러온다
const XLSX_URLS = ["https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs", "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/xlsx.mjs"];
let xlsxLib = null;
async function loadXLSX() {
  if (xlsxLib) return xlsxLib;
  for (const u of XLSX_URLS) {
    try { xlsxLib = await import(u); return xlsxLib; } catch (e) { console.warn("SheetJS load failed", u, e); }
  }
  throw new Error("엑셀 처리 모듈을 불러오지 못했습니다. 인터넷 연결을 확인하세요.");
}

// 스캔 PDF 글자 인식(tesseract.js)도 스캔 페이지가 있을 때만 불러온다. 프로그램·한국어 모델만 내려받고, PDF 이미지는 이 브라우저 밖으로 나가지 않는다.
const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js";
function pdfOcr() {
  let worker = null;
  const getWorker = async () => {
    if (worker) return worker;
    let T;
    try { T = await import(TESSERACT_URL); } catch { throw new Error("스캔 PDF 글자 인식 모듈을 불러오지 못했습니다. 인터넷 연결을 확인하세요."); }
    worker = await (T.default || T).createWorker("kor");
    return worker;
  };
  const createCanvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
  return { ocr: makeOcr(getWorker, { createCanvas }), done: () => worker?.terminate() };
}

const FILE_KINDS = {
  pdf: { re: /\.pdf$/i, label: "PDF" },
  xlsx: { re: /\.(xlsx|xlsm|xls)$/i, label: "엑셀" },
  csv: { re: /\.csv$/i, label: "CSV" },
  md: { re: /\.(md|markdown|txt)$/i, label: "MD" },
  json: { re: /\.json$/i, label: "JSON" },
};
function fileKind(file) {
  for (const [k, v] of Object.entries(FILE_KINDS)) if (v.re.test(file.name)) return k;
  if (file.type === "application/pdf") return "pdf";
  if (file.type === "application/json") return "json";
  if (/spreadsheet|excel/.test(file.type)) return "xlsx";
  if (file.type === "text/markdown") return "md";
  return null;
}
// UTF-8이 아니면(엑셀에서 저장한 CSV 등) EUC-KR로 다시 읽는다
function decodeText(buf) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, ""); }
  catch { return new TextDecoder("euc-kr").decode(buf); }
}

// ---------------- 상수 ----------------
const SOURCE_LABEL = { pdf: "PDF", json: "JSON", md: "MD", xlsx: "엑셀", csv: "CSV", "neis-xlsx": "나이스 엑셀", "neis-csv": "나이스 CSV", text: "텍스트" };
const I_AREA_LABEL = { 출결상황: "출결", 자율활동: "자율", 동아리활동: "동아리", 진로활동: "진로", 세부능력및특기사항: "세특", 독서활동상황: "독서", 행동특성및종합의견: "행특", 기타: "기타" };
const LEVEL_CLS = { 위반: "bad", 주의: "warn", 확인: "info" };

// ---------------- 상태 (메모리에만 존재) ----------------
const newInspect = () => ({
  rule: [],
  ai: [],
  overview: "",
  state: "idle", // idle | loading | done | error
  progress: 0,
  error: "",
  ranAt: null,
  filter: { level: "all", area: "all", source: "all", q: "", hideDone: false },
});

const S = {
  students: [], // [{ id, label, safeFileId, sanitized, noNumber, duplicate, selected, record, inspectText, edit, inspect }]
  currentId: null,
  tab: "summary", // summary | all | student | data
  summaryFilter: { status: "all", sort: "no", q: "" },
  allFilter: { student: "all", level: "all", area: "all", source: "all", q: "", hideDone: false },
  batch: { running: false, total: 0, done: 0, currentId: null, currentLabel: "", abort: null },
  uploadNotice: null, // { sanitized, noNumber, duplicate, failed: [] }
  classAnalysis: { pairs: [], commonPhrases: [], totalChecked: 0 },
};

// ---------------- 유틸 ----------------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2));
const today = () => new Date().toLocaleDateString("ko-KR");
const isoDate = () => new Date().toISOString().slice(0, 10);

const ICONS = {
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  sparkle: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  wand: '<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8l1.4 1.4M17.8 6.2l1.4-1.4M12.2 6.2l-1.4-1.4"/><path d="M3 21l9-9"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  print: '<path d="M6 9V2h12v7"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v8H6z"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  book: '<path d="M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4z"/><path d="M20 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 20a6.5 6.5 0 0 0-3-5.5"/>',
  prev: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3M18.5 4.5l2 2"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ""}</svg>`;
const hydrateIcons = (root = document) => $$("[data-icon]", root).forEach((el) => { el.innerHTML = icon(el.dataset.icon); el.removeAttribute("data-icon"); });

let toastTimer;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast show" + (err ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = "toast"), err ? 4400 : 2400);
}

const currentStudent = () => S.students.find((st) => st.id === S.currentId) || S.students[0] || null;
const studentItems = (st) => (st ? [...st.inspect.rule, ...st.inspect.ai] : []);
const studentLiveItems = (st) => studentItems(st).filter((x) => !x.ignored);
const allClassItems = () => S.students.flatMap((st) => studentItems(st).map((x) => ({ ...x, _student: st })));
const allClassLiveItems = () => S.students.flatMap((st) => studentLiveItems(st).map((x) => ({ ...x, _student: st })));

function studentCounts(st) {
  const live = studentLiveItems(st);
  let bad = 0, warn = 0, info = 0, done = 0;
  for (const x of live) {
    if (x.level === "위반") bad++;
    else if (x.level === "주의") warn++;
    else info++;
    if (x.done) done++;
  }
  return { bad, warn, info, total: live.length, done };
}

function classCounts() {
  let bad = 0, warn = 0, info = 0, total = 0, done = 0, aiDone = 0, aiErr = 0;
  for (const st of S.students) {
    const c = studentCounts(st);
    bad += c.bad; warn += c.warn; info += c.info; total += c.total; done += c.done;
    if (st.inspect.state === "done") aiDone++;
    if (st.inspect.state === "error") aiErr++;
  }
  return { bad, warn, info, total, done, aiDone, aiErr };
}

// ---------------- API 설정 (Google Gemini) ----------------
const STORE = { key: "gemini_api_key", model: "gemini_model", migrated: "gemini_model_default_helium_v1" };
const AUTO_FLASH = "auto-flash";
const CUSTOM_OPT = "__custom__";
const DEFAULT_MODEL = "gemini-helium";
const LEGACY_DEFAULT_MODELS = new Set(["gemini-4-hydrogen", AUTO_FLASH]);
const server = {
  key: false,
  model: DEFAULT_MODEL,
  defaultFlash: "gemini-helium",
  models: [],
  liveModels: [],
  latestFlash: "",
  modelsLoaded: false,
};
let keyState = "none"; // none | unknown | ok | bad
let modelsReqSeq = 0;
const lget = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
const lset = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };

// 이전 기본값(gemini-4-hydrogen·auto-flash)이 저장되어 있던 브라우저를 기본 모델(gemini-helium)로 1회 전환
try {
  if (!lget(STORE.migrated)) {
    const saved = lget(STORE.model);
    if (!saved || LEGACY_DEFAULT_MODELS.has(saved)) lset(STORE.model, DEFAULT_MODEL);
    lset(STORE.migrated, "1");
  }
} catch {}

const cleanModelId = (v) => String(v || "").trim().replace(/^models\//i, "");
const isValidModelId = (v) => /^[\w.\-:/@]{1,100}$/.test(v);

function getKey() {
  try { return sessionStorage.getItem(STORE.key) || localStorage.getItem(STORE.key) || ""; } catch { return ""; }
}
function getModel() { return lget(STORE.model) || DEFAULT_MODEL; }
function saveModel(m) {
  const clean = cleanModelId(m);
  lset(STORE.model, clean || DEFAULT_MODEL);
}
function resolvedFlashName() { return server.latestFlash || server.defaultFlash || DEFAULT_MODEL; }
function modelLabel(m = getModel()) {
  return m === AUTO_FLASH ? `최신 Flash 자동 (${resolvedFlashName()})` : m;
}
function storeKey(k, keep) {
  try {
    localStorage.removeItem(STORE.key); sessionStorage.removeItem(STORE.key);
    if (k) (keep === "session" ? sessionStorage : localStorage).setItem(STORE.key, k);
  } catch {}
}
function authHeaders() {
  const h = { "x-ai-model": getModel() };
  const k = getKey();
  if (k) h["x-gemini-key"] = k;
  return h;
}
function hasAnyKey() { return !!getKey() || server.key; }
const maskKey = (k) => (k.length > 12 ? `${k.slice(0, 5)}…${k.slice(-4)}` : "••••");

function setKeyState(s) {
  keyState = s;
  const dot = $("#keyDot"), label = $("#keyLabel");
  dot.className = "kdot" + (s === "ok" ? " ok" : s === "unknown" ? " wait" : "");
  label.textContent = s === "none" ? "API 설정" : s === "bad" ? "Gemini 키 확인 필요" : "Gemini 사용 중";
  $("#keyBtn").dataset.prov = s === "none" ? "" : "gemini";
  const m = modelLabel();
  $("#keyBtn").title = s === "ok" ? `Gemini 연결 정상 · 모델 ${m} · 클릭해서 API 설정 변경` : "API 설정 (Google Gemini)";
  syncBatchBtn();
}

function keyFormat(k) {
  if (!k) return ["", ""];
  if (/\s/.test(k)) return ["warn", "키 중간에 공백이나 줄바꿈이 있습니다. 다시 복사해 보세요."];
  if (k.startsWith("AQ.")) return ["ok", "✓ 새 형식(AQ.) Gemini API 키입니다."];
  if (k.startsWith("AIza")) return ["ok", "✓ 이전 형식(AIza) API 키입니다. 그대로 사용할 수 있습니다."];
  return ["warn", "Gemini 키는 보통 <code>AQ.</code> 또는 <code>AIza</code>로 시작합니다. 맞는 키인지 확인하세요."];
}

function showTest(kind, title, sub) {
  const box = $("#testBox");
  box.hidden = false;
  box.className = "test-box " + kind;
  box.innerHTML = `${kind === "run" ? '<span class="spin"></span>' : icon(kind === "ok" ? "check" : "alert")}<div><b>${title}</b>${sub ? `<p>${sub}</p>` : ""}</div>`;
}

function syncCustomRow(focus = false) {
  const isCustom = $("#geminiModel").value === CUSTOM_OPT;
  $("#customModelRow").hidden = !isCustom;
  if (isCustom && focus) setTimeout(() => $("#customModelInput").focus(), 0);
}

function modelInput() {
  if ($("#geminiModel").value === CUSTOM_OPT) return cleanModelId($("#customModelInput").value);
  return $("#geminiModel").value || DEFAULT_MODEL;
}

function validateModelSelection() {
  if ($("#geminiModel").value !== CUSTOM_OPT) return { ok: true, model: $("#geminiModel").value || DEFAULT_MODEL };
  const raw = cleanModelId($("#customModelInput").value);
  if (!raw) {
    showTest("bad", "직접 입력할 모델 ID를 입력하세요.", "예: gemini-helium, gemini-3.8-flash, gemini-2.5-pro");
    $("#customModelInput").focus();
    return { ok: false, model: "" };
  }
  if (!isValidModelId(raw)) {
    showTest("bad", "모델 ID 형식이 올바르지 않습니다.", "공백 없이 영문·숫자·하이픈(-)·점(.) 등으로 입력하세요. (예: gemini-helium)");
    $("#customModelInput").focus();
    return { ok: false, model: "" };
  }
  $("#customModelInput").value = raw;
  return { ok: true, model: raw };
}

function fillModels(list, opts = {}) {
  const sel = $("#geminiModel");
  const curCustom = opts.preserveCustom && sel.value === CUSTOM_OPT;
  const target = opts.selected ?? (curCustom ? CUSTOM_OPT : (sel.value || getModel()));
  const base = list?.length ? list : (server.liveModels.length ? server.liveModels : server.models);
  const items = [...new Set(base.filter((m) => m && m !== DEFAULT_MODEL && m !== AUTO_FLASH && m !== CUSTOM_OPT))];
  const groupLabel = server.modelsLoaded
    ? `실시간 조회된 Gemini 모델 (${items.length}개)`
    : "기본 예비 모델 (키 입력 시 실시간 조회)";
  const autoText = `최신 Flash 자동 선택 — 현재 ${resolvedFlashName()}`;
  sel.innerHTML = [
    `<option value="${DEFAULT_MODEL}">${esc(DEFAULT_MODEL)} (기본)</option>`,
    `<option value="${AUTO_FLASH}">${esc(autoText)}</option>`,
    `<option value="${CUSTOM_OPT}">직접 입력 (모델 ID 직접 지정)…</option>`,
    items.length ? `<optgroup label="${esc(groupLabel)}">${items.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("")}</optgroup>` : "",
  ].join("");

  if (target === CUSTOM_OPT) {
    sel.value = CUSTOM_OPT;
  } else if (target === DEFAULT_MODEL || target === AUTO_FLASH || items.includes(target)) {
    sel.value = target;
  } else if (target) {
    sel.value = CUSTOM_OPT;
    $("#customModelInput").value = target;
  } else {
    sel.value = DEFAULT_MODEL;
  }
  syncCustomRow(false);
}

function applyLiveModels(models, latestFlash, opts = {}) {
  if (latestFlash) server.latestFlash = latestFlash;
  if (Array.isArray(models) && models.length) {
    server.liveModels = models;
    server.modelsLoaded = true;
  }
  fillModels(server.liveModels, opts);
}

async function testKey(k, model) {
  showTest("run", "연결 테스트 중…", "실시간 모델 목록 조회 및 Gemini 연결을 확인합니다.");
  try {
    const res = await fetch("/api/test-key", { method: "POST", headers: { "Content-Type": "application/json", ...(k ? {} : authHeaders()) }, body: JSON.stringify({ key: k, model }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `연결 실패 (${res.status})`);
    const hasLive = Array.isArray(d.models) && d.models.length > 0;
    applyLiveModels(d.models, d.latestFlash || (d.auto ? d.model : ""), { preserveCustom: true });
    if (hasLive) {
      const fmt = $("#modelFmt");
      fmt.className = "key-fmt ok";
      fmt.textContent = `✓ 이 키로 쓸 수 있는 최신 Gemini 모델 ${d.models.length}개를 실시간 불러왔습니다. (최신 Flash: ${resolvedFlashName()})`;
    }
    const usedText = d.auto || model === AUTO_FLASH
      ? `최신 Flash 자동 선택 → <b style="display:inline">${esc(d.modelVersion || d.model)}</b>`
      : `모델 <b style="display:inline">${esc(d.modelVersion || d.model)}</b>${d.fellBack ? ` · <span style="color:var(--warn,#b45309)">${esc(model)} 대신 사용${d.fallbackStatus ? ` (${d.fallbackStatus})` : ""}</span>` : ""}`;
    showTest("ok", "연결 성공! 바로 사용할 수 있습니다.", `Gemini · ${usedText} · 응답 ${(d.ms / 1000).toFixed(1)}초${d.source === "server" ? " · 서버(.env) 키 사용" : ""}`);
    return true;
  } catch (e) {
    const tip = /한도/.test(e.message) ? "무료 등급 한도일 수 있습니다. 1분 뒤 다시 시도하거나 결제를 연결하세요."
      : /모델을 찾지 못했/.test(e.message) ? "‘목록’ 버튼으로 실시간 모델을 불러오거나, ‘직접 입력’에서 모델 ID를 확인해 보세요."
      : /접근을 차단/.test(e.message) ? "학교 계정이 아닌 개인 Google 계정(시크릿 창에서 로그인 권장)으로 새 키를 만들어 시도해 보세요."
      : /권한이 없습니다/.test(e.message) ? "학교 계정이 아닌 개인 Google 계정으로 새 키를 만들어 시도해 보세요."
      : /키가 올바르지/.test(e.message) ? "AI Studio에서 키를 다시 복사해 붙여넣어 보세요."
      : /Failed to fetch|NetworkError/i.test(e.message) ? "앱 서버(npm start)가 실행 중인지 확인하세요." : "";
    showTest("bad", esc(e.message), tip);
    return false;
  }
}

function openKeyDialog() {
  const dlg = $("#keyDlg");
  $("#keyInput").value = getKey();
  $("#keyInput").type = "password";
  fillModels([], { selected: getModel() });
  $("#geminiGuide").open = !getKey() && !server.key;
  $("#testBox").hidden = true;
  let keep = "local";
  try { if (sessionStorage.getItem(STORE.key)) keep = "session"; } catch {}
  $$('input[name="keep"]', dlg).forEach((r) => (r.checked = r.value === keep));
  if (keyState === "ok") showTest("ok", "현재 Gemini로 연결되어 있습니다.", getKey() ? `저장된 키 ${esc(maskKey(getKey()))} · 모델 ${esc(modelLabel())}` : `서버(.env) 키 사용 중 · 모델 ${esc(modelLabel())}`);
  else if (!getKey() && server.key) showTest("ok", "서버(.env)에 키가 설정되어 있습니다.", "따로 입력하지 않아도 됩니다. 다른 키를 쓰려면 아래에 입력하세요.");
  updateFmt();
  if (!dlg.open) dlg.showModal();
  if (getKey() || server.key) {
    loadGeminiModels({ auto: true });
  } else {
    const fmt = $("#modelFmt");
    fmt.className = "key-fmt";
    fmt.textContent = "기본 모델은 gemini-helium입니다. 키를 입력하고 연결 테스트를 하면 최신 모델 목록을 실시간 조회합니다.";
  }
  setTimeout(() => $("#keyInput").focus(), 50);
}
function updateFmt() {
  const [cls, msg] = keyFormat($("#keyInput").value.trim());
  const el = $("#keyFmt");
  el.className = "key-fmt " + cls;
  el.innerHTML = msg;
}

async function loadGeminiModels({ auto = false } = {}) {
  const k = $("#keyInput").value.trim();
  const fmt = $("#modelFmt");
  if (!k && !server.key) {
    if (!auto) { fmt.className = "key-fmt warn"; fmt.textContent = "Gemini 키를 먼저 붙여넣으세요."; }
    return;
  }
  const seq = ++modelsReqSeq;
  fmt.className = "key-fmt";
  fmt.textContent = "최신 Gemini 모델 목록을 실시간 조회하는 중…";
  try {
    const res = await fetch("/api/gemini-models", { method: "POST", headers: { "Content-Type": "application/json", ...(k ? {} : authHeaders()) }, body: JSON.stringify({ key: k }) });
    const d = await res.json().catch(() => ({}));
    if (seq !== modelsReqSeq) return;
    if (!res.ok) throw new Error(d.error || `불러오기 실패 (${res.status})`);
    applyLiveModels(d.models || [], d.latestFlash || "", { preserveCustom: true });
    setKeyState(keyState);
    fmt.className = "key-fmt ok";
    fmt.textContent = `✓ 이 키로 쓸 수 있는 최신 Gemini 모델 ${d.models?.length || 0}개를 불러왔습니다. (최신 Flash: ${resolvedFlashName()})`;
  } catch (e) {
    if (seq !== modelsReqSeq) return;
    fmt.className = "key-fmt warn";
    fmt.textContent = auto
      ? `실시간 목록을 불러오지 못했습니다. 기본 자동 선택 또는 ‘직접 입력’을 사용할 수 있습니다.`
      : `목록을 불러오지 못했습니다. 기본 자동 선택 또는 ‘직접 입력’을 사용하세요. (${e.message.slice(0, 120)})`;
  }
}

function initKeyDialog() {
  $("#keyBtn").onclick = () => openKeyDialog();
  const input = $("#keyInput");
  const customInput = $("#customModelInput");
  input.oninput = updateFmt;
  input.addEventListener("paste", () => setTimeout(() => { input.value = input.value.trim(); updateFmt(); }, 0));
  input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("#keySave").click(); } };
  $$("#keyDlg .key-eye").forEach((btn) => (btn.onclick = () => {
    const el = $("#" + btn.dataset.eye);
    el.type = el.type === "password" ? "text" : "password";
    btn.innerHTML = icon(el.type === "password" ? "eye" : "lock");
  }));
  $("#geminiModel").onchange = () => {
    const val = $("#geminiModel").value;
    syncCustomRow(true);
    if (val === CUSTOM_OPT) {
      const fmt = $("#modelFmt");
      fmt.className = "key-fmt";
      fmt.textContent = "Google에서 새로 공개된 모델 ID를 바로 입력해 연결 테스트·사용할 수 있습니다.";
      return;
    }
    if (hasAnyKey()) { saveModel(val); setKeyState(keyState); }
  };
  customInput.oninput = () => {
    const raw = cleanModelId(customInput.value);
    const fmt = $("#modelFmt");
    if (!raw) {
      fmt.className = "key-fmt";
      fmt.textContent = "모델 ID를 입력하세요. (예: gemini-helium, gemini-3.8-flash)";
    } else if (!isValidModelId(raw)) {
      fmt.className = "key-fmt warn";
      fmt.textContent = "공백 없이 영문·숫자·하이픈(-)·점(.) 등으로 입력하세요.";
    } else {
      fmt.className = "key-fmt ok";
      fmt.textContent = `✓ 직접 입력 모델: ${raw} (연결 테스트로 바로 확인할 수 있습니다.)`;
    }
  };
  customInput.onchange = () => {
    const raw = cleanModelId(customInput.value);
    if (raw && isValidModelId(raw)) {
      customInput.value = raw;
      if (hasAnyKey()) { saveModel(raw); setKeyState(keyState); }
    }
  };
  customInput.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("#keySave").click(); } };
  $("#geminiModelsBtn").onclick = () => loadGeminiModels({ auto: false });
  $("#keyTest").onclick = async () => {
    const k = input.value.trim();
    if (!k && !server.key) { showTest("bad", "키를 먼저 붙여넣으세요.", "‘Gemini 키 발급 방법’을 따라 AI Studio에서 키를 만들 수 있습니다."); return input.focus(); }
    const sel = validateModelSelection();
    if (!sel.ok) return;
    $("#keyTest").disabled = true;
    await testKey(k, sel.model);
    $("#keyTest").disabled = false;
  };
  $("#keySave").onclick = async () => {
    const k = input.value.trim();
    const sel = validateModelSelection();
    if (!sel.ok) return;
    const model = sel.model;
    if (!k) {
      if (server.key) { storeKey(""); saveModel(model); $("#keyDlg").close(); setKeyState("unknown"); silentKeyCheck(); return toast("서버(.env)의 Gemini 키를 사용합니다."); }
      showTest("bad", "키를 먼저 붙여넣으세요.", "");
      return input.focus();
    }
    const btn = $("#keySave");
    btn.disabled = true; btn.textContent = "확인 중…";
    const ok = await testKey(k, model);
    btn.disabled = false; btn.textContent = "테스트 후 저장";
    if (!ok) return;
    storeKey(k, $('input[name="keep"]:checked').value);
    saveModel(model);
    setKeyState("ok");
    setTimeout(() => $("#keyDlg").close(), 700);
    toast(`Gemini 키를 저장했습니다. 이제 ${modelLabel(model)}(으)로 AI 정밀 점검을 시작할 수 있어요.`);
  };
  $("#keyClear").onclick = () => {
    if (!getKey() && !input.value) return toast("저장된 키가 없습니다.");
    if (!confirm("이 브라우저에 저장된 Gemini API 키를 삭제할까요?")) return;
    storeKey("");
    input.value = "";
    server.liveModels = [];
    server.latestFlash = "";
    server.modelsLoaded = false;
    fillModels([], { selected: getModel() });
    updateFmt();
    $("#testBox").hidden = true;
    setKeyState(hasAnyKey() ? "unknown" : "none");
    toast("저장된 API 키를 삭제했습니다.");
  };
}

async function silentKeyCheck() {
  if (!hasAnyKey()) return setKeyState("none");
  setKeyState("unknown");
  try {
    const res = await fetch("/api/test-key", { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: "{}" });
    const d = await res.json().catch(() => ({}));
    if (res.ok) {
      applyLiveModels(d.models, d.latestFlash || (d.auto ? d.model : ""), { preserveCustom: true });
      setKeyState("ok");
    } else {
      setKeyState("bad");
    }
  } catch { setKeyState("unknown"); }
}

// ---------------- 테마 ----------------
function initTheme() {
  const btn = $("#themeBtn");
  const apply = (t) => {
    if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
    const dark = t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    btn.innerHTML = icon(dark ? "sun" : "moon");
  };
  let saved = null;
  try { saved = localStorage.getItem("theme"); } catch {}
  apply(saved);
  btn.onclick = () => {
    const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    try { localStorage.setItem("theme", next); } catch {}
    apply(next);
  };
}

// ---------------- 다중 업로드 & 파싱 ----------------
function initUpload() {
  const dz = $("#dropzone"), input = $("#fileInput"), addInput = $("#addFileInput");
  dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  input.onchange = () => { if (input.files?.length) handleFiles(input.files, { append: false }); input.value = ""; };
  addInput.onchange = () => { if (addInput.files?.length) handleFiles(addInput.files, { append: true }); addInput.value = ""; };
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("over"); }));
  dz.addEventListener("drop", (e) => { if (e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files, { append: false }); });

  // 작업 화면 전체에서도 드래그 앤 드롭으로 파일 추가 가능
  const ws = $("#workspace");
  ws.addEventListener("dragover", (e) => { e.preventDefault(); });
  ws.addEventListener("drop", (e) => {
    e.preventDefault();
    if (!ws.hidden && e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files, { append: true });
  });
}

async function parseUploadedFile(file, ocrBundle, onOcrProgress) {
  const kind = fileKind(file);
  if (!kind) throw new Error("지원하지 않는 형식입니다(PDF, 엑셀, CSV, MD, JSON만 지원).");
  if (file.size > 30 * 1024 * 1024) throw new Error("30MB 이하 파일만 올릴 수 있습니다.");
  const buf = new Uint8Array(await file.arrayBuffer());
  let record;
  if (kind === "pdf") {
    record = await parseSaenggibu(pdfjsLib, buf, {
      ocr: ocrBundle.ocr,
      onProgress: (p) => { if (p.ocr) onOcrProgress?.(p); },
    });
    record.meta.source = "pdf";
    if (!recordCount(record) && !record.rawText?.trim()) {
      throw new Error("생기부 형식을 인식하지 못했습니다. NEIS 출력 PDF인지 확인하세요.");
    }
    return { mode: "single", record };
  }
  if (kind === "json") {
    record = jsonToRecord(decodeText(buf), "json");
  } else if (kind === "md") {
    record = markdownToRecord(decodeText(buf), "md");
  } else {
    const XLSX = await loadXLSX();
    const wb = kind === "csv" ? XLSX.read(decodeText(buf), { type: "string" }) : XLSX.read(buf, { type: "array" });
    const parsed = workbookToEntries(XLSX, wb, kind);
    if (parsed.mode === "neis") {
      if (!parsed.students.length) throw new Error("나이스 엑셀에서 점검할 기록 내용이 비어 있습니다.");
      return parsed;
    }
    record = parsed.record;
  }
  if (!recordCount(record) && !record.rawText?.trim()) throw new Error("파일에서 읽을 내용이 없습니다.");
  return { mode: "single", record };
}

let uploading = false;
async function handleFiles(fileList, { append = false } = {}) {
  if (uploading) return toast("파일을 읽는 중입니다. 잠시만 기다려 주세요.");
  if (S.batch.running) return toast("AI 일괄 점검 중에는 파일을 추가할 수 없습니다. 먼저 중지하세요.", true);
  const files = [...fileList];
  if (!files.length) return;
  uploading = true;

  const stEl = $("#dzStatus"), barEl = $("#dzBar"), barFill = $("#dzBar div");
  const showLandingProgress = !append;
  if (showLandingProgress) {
    stEl.hidden = false; stEl.className = "dz-status";
    barEl.hidden = false; barFill.style.width = "0%";
  }

  const existingLabels = new Set(append ? S.students.map((s) => s.label) : []);
  const neisByLabel = new Map();
  if (append) {
    for (const st of S.students) {
      if (String(st.record?.meta?.source || "").startsWith("neis-") && !st.noNumber) {
        neisByLabel.set(st.label, st);
      }
    }
  }
  const added = [];
  const mergedStudents = new Set();
  const failed = [];
  let sanitized = 0, noNumber = 0, duplicate = 0;
  let neisFiles = 0, neisStudents = 0, neisMerged = 0, neisSkippedEmpty = 0, neisMissing = 0, neisInlineMasked = 0;

  const ocrBundle = pdfOcr();
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const msg = `브라우저에서 영역 추출 및 규칙 점검 중… (${i + 1}/${files.length}개 파일)`;
      if (showLandingProgress) {
        stEl.textContent = msg;
        barFill.style.width = `${Math.round(((i + 0.5) / files.length) * 100)}%`;
      } else {
        toast(msg);
      }
      try {
        const parsed = await parseUploadedFile(file, ocrBundle, (p) => {
          const ocrMsg = `파일 ${i + 1}/${files.length} 스캔 PDF 글자 인식 중… ${p.page}/${p.pages}쪽`;
          if (showLandingProgress) stEl.textContent = ocrMsg;
        });

        if (parsed.mode === "neis") {
          neisFiles++;
          neisSkippedEmpty += parsed.skippedEmpty || 0;
          neisMissing += parsed.missingCount || 0;
          neisInlineMasked += parsed.inlineNameMasked || 0;
          for (const entry of parsed.students) {
            // 같은 번호의 나이스 엑셀 기록이 이미 있으면 한 학생으로 통합(번호 미지정 행은 절대 통합하지 않음)
            if (!entry.noNumber && entry.rawLabel && neisByLabel.has(entry.rawLabel)) {
              const target = neisByLabel.get(entry.rawLabel);
              mergeRecords(target.record, entry.record);
              target.inspectText = inspectText(target.record);
              target.edit = { fmt: target.edit.fmt || "md", draft: null };
              if (target.inspect.state === "done") target.inspect.state = "idle";
              runRuleCheck(target);
              mergedStudents.add(target.id);
              neisMerged++;
              continue;
            }
            const metaId = allocateStudentLabel(entry.rawLabel, existingLabels);
            const student = {
              id: uid(),
              label: metaId.label,
              safeFileId: metaId.safeFileId,
              sanitized: false,
              noNumber: metaId.noNumber,
              duplicate: metaId.duplicate,
              selected: true,
              record: entry.record,
              inspectText: inspectText(entry.record),
              edit: { fmt: "md", draft: null },
              inspect: newInspect(),
            };
            runRuleCheck(student);
            added.push(student);
            neisStudents++;
            if (!metaId.noNumber && !metaId.duplicate) neisByLabel.set(metaId.label, student);
            if (metaId.noNumber) noNumber++;
            if (metaId.duplicate) duplicate++;
          }
        } else {
          // 파일명에서 안전한 숫자 식별자만 추출하고, 원본 파일명 문자열은 즉시 폐기한다
          const metaId = resolveStudentId(file.name, existingLabels);
          const student = {
            id: uid(),
            label: metaId.label,
            safeFileId: metaId.safeFileId,
            sanitized: metaId.sanitized,
            noNumber: metaId.noNumber,
            duplicate: metaId.duplicate,
            selected: true,
            record: parsed.record,
            inspectText: inspectText(parsed.record),
            edit: { fmt: "md", draft: null },
            inspect: newInspect(),
          };
          runRuleCheck(student);
          added.push(student);
          if (metaId.sanitized) sanitized++;
          if (metaId.noNumber) noNumber++;
          if (metaId.duplicate) duplicate++;
        }
      } catch (e) {
        const safeErrLabel = fileKind(file) === "xlsx" || fileKind(file) === "csv"
          ? `엑셀 파일 #${i + 1}`
          : resolveStudentId(file.name, new Set()).label;
        failed.push({ label: safeErrLabel, reason: e.message || "파일을 읽지 못했습니다." });
      }
      if (showLandingProgress) barFill.style.width = `${Math.round(((i + 1) / files.length) * 100)}%`;
    }
  } finally {
    await ocrBundle.done();
    uploading = false;
  }

  if (!added.length && !neisMerged) {
    const errText = failed.length ? `${failed[0].label}: ${failed[0].reason}` : "읽을 수 있는 파일이 없습니다.";
    if (showLandingProgress) {
      stEl.textContent = errText;
      stEl.classList.add("err");
      barEl.hidden = true;
    } else {
      toast(errText, true);
    }
    return;
  }

  S.students = append ? [...S.students, ...added] : added;
  sortStudents();
  runClassCrossChecks();
  if (!S.currentId || !S.students.some((s) => s.id === S.currentId)) {
    S.currentId = S.students[0].id;
  }
  S.uploadNotice = (sanitized || noNumber || duplicate || neisFiles || failed.length)
    ? { sanitized, noNumber, duplicate, neisFiles, neisStudents, neisMerged, neisSkippedEmpty, neisMissing, neisInlineMasked, failed }
    : (append ? S.uploadNotice : null);

  $("#landing").hidden = true;
  $("#workspace").hidden = false;
  if (showLandingProgress) { stEl.hidden = true; barEl.hidden = true; }

  // 1명만 올렸으면 바로 학생별 점검으로, 여러 명이면 학급 요약으로 이동
  if (!append) setTab(S.students.length === 1 ? "student" : "summary");
  renderAll();
  const touched = [...added, ...S.students.filter((s) => mergedStudents.has(s.id) && !added.includes(s))];
  const totalRule = touched.reduce((n, s) => n + s.inspect.rule.length, 0);
  if (!added.length && neisMerged) {
    toast(`기존 ${mergedStudents.size}명의 기록에 나이스 엑셀 자료를 통합하고 규칙 점검을 갱신했습니다 (지적 ${totalRule}건).`);
  } else {
    toast(`${added.length}명의 생기부를 읽고 규칙 점검을 마쳤습니다${neisMerged ? ` · 기존 ${neisMerged}건 통합` : ""} (지적 ${totalRule}건${failed.length ? ` · 실패 ${failed.length}건` : ""}).`);
  }
  window.scrollTo({ top: 0 });
}

function sortStudents() {
  S.students.sort((a, b) => compareStudentLabels(a.label, b.label));
}

// ---------------- 사이드바 & 공통 설정 ----------------
function initSide() {
  $("#addFilesBtn").onclick = () => $("#addFileInput").click();
  $("#resetBtn").onclick = () => {
    if (S.batch.running) return toast("진행 중인 AI 점검을 먼저 중지하세요.", true);
    if (S.students.length && !confirm(`업로드된 ${S.students.length}명의 생기부와 점검 결과가 모두 사라집니다. 초기화할까요?`)) return;
    S.students = []; S.currentId = null; S.uploadNotice = null; S.classAnalysis = { pairs: [], commonPhrases: [], totalChecked: 0 };
    $("#workspace").hidden = true;
    $("#landing").hidden = false;
    $("#dzStatus").hidden = true;
    $("#dzBar").hidden = true;
  };
  $("#goSummaryBtn").onclick = () => setTab("summary");

  // 공통 점검 설정: 추가 지침·학교 고유 명칭은 이 브라우저에 저장한다
  const guide = $("#inspectGuide"), terms = $("#customTerms");
  guide.value = lget("inspect_guide");
  terms.value = lget("inspect_terms") || DEFAULT_TERMS;
  guide.oninput = () => lset("inspect_guide", guide.value);
  let termTimer;
  terms.oninput = () => {
    lset("inspect_terms", terms.value === DEFAULT_TERMS ? "" : terms.value);
    clearTimeout(termTimer);
    termTimer = setTimeout(() => {
      if (S.students.length) {
        runAllRuleChecks();
        renderAll();
      }
    }, 600);
  };

  $("#batchAiBtn").onclick = () => {
    if (S.batch.running) {
      stopBatchAI();
      return;
    }
    const pending = S.students.filter((s) => s.inspect.state !== "done");
    if (pending.length) {
      runBatchAI(pending);
    } else if (S.students.length) {
      if (!confirm(`이미 ${S.students.length}명 모두 AI 정밀 점검을 완료했습니다. 전체 학생을 다시 점검할까요?`)) return;
      runBatchAI(S.students);
    }
  };
}

function renderSidebar() {
  $("#fileMeta").textContent = `${S.students.length}명 업로드됨`;
  const c = classCounts();
  $("#stuListMeta").textContent = `AI ${c.aiDone}/${S.students.length}`;
  const listEl = $("#stuList");
  listEl.innerHTML = S.students.map((st) => {
    const sc = studentCounts(st);
    const active = st.id === S.currentId && (S.tab === "student" || S.tab === "data");
    const aiTag = st.inspect.state === "loading" ? `<span class="stu-ai loading">AI 중</span>`
      : st.inspect.state === "done" ? `<span class="stu-ai done">AI</span>`
      : st.inspect.state === "error" ? `<span class="stu-ai error">오류</span>`
      : `<span class="stu-ai">규칙</span>`;
    const pills = sc.total === 0
      ? `<span class="mpill ok" title="지적 없음">✓</span>`
      : `${sc.bad ? `<span class="mpill bad" title="위반 ${sc.bad}건">${sc.bad}</span>` : ""}${sc.warn ? `<span class="mpill warn" title="주의 ${sc.warn}건">${sc.warn}</span>` : ""}${sc.info ? `<span class="mpill info" title="확인 ${sc.info}건">${sc.info}</span>` : ""}`;
    return `<button type="button" class="stu-item ${active ? "on" : ""}" data-sid="${st.id}" role="option" aria-selected="${active}">
      <span class="stu-no">${esc(st.label)}</span>
      <span class="stu-pills">${pills}</span>
      ${aiTag}
    </button>`;
  }).join("");
  listEl.onclick = (e) => {
    const b = e.target.closest("[data-sid]");
    if (!b) return;
    selectStudent(b.dataset.sid, S.tab === "data" ? "data" : "student");
  };
  syncBatchBtn();
}

function selectStudent(id, targetTab = "student") {
  S.currentId = id;
  setTab(targetTab);
  renderSidebar();
  if (targetTab === "student") renderStudentInspect();
  if (targetTab === "data") renderData();
  renderTabs();
}

function syncBatchBtn() {
  const b = $("#batchAiBtn"); if (!b) return;
  const mini = $("#batchMini"), bar = $("#batchMiniBar"), txt = $("#batchMiniText");
  const pending = S.students.filter((s) => s.inspect.state !== "done").length;
  if (S.batch.running) {
    b.classList.add("danger");
    b.innerHTML = `${icon("stop")}AI 일괄 점검 중지 (${S.batch.done}/${S.batch.total})`;
    mini.hidden = false;
    bar.style.width = `${S.batch.total ? Math.round((S.batch.done / S.batch.total) * 100) : 0}%`;
    txt.textContent = S.batch.currentLabel ? `${S.batch.currentLabel} 정밀 점검 중…` : "준비 중…";
  } else {
    b.classList.remove("danger");
    mini.hidden = true;
    b.disabled = !S.students.length;
    if (!S.students.length) b.innerHTML = `${icon("sparkle")}전체 AI 정밀 점검`;
    else if (pending === S.students.length) b.innerHTML = `${icon("sparkle")}전체 AI 정밀 점검 (${S.students.length}명)`;
    else if (pending > 0) b.innerHTML = `${icon("sparkle")}미점검 ${pending}명 AI 점검`;
    else b.innerHTML = `${icon("sparkle")}전체 AI 정밀 점검 다시`;
  }
  const h = $("#inspectHint");
  if (h) {
    h.innerHTML = hasAnyKey()
      ? `규칙 점검은 즉시 끝납니다. AI 정밀 점검은 학생별로 순차 진행됩니다. <span style="color:var(--text-3)">(Gemini · ${esc(modelLabel())})</span>`
      : `규칙 점검은 키 없이 됩니다. AI 정밀 점검은 <a href="#" id="hintKey">API 키 설정</a> 후 사용하세요.`;
    $("#hintKey")?.addEventListener("click", (e) => { e.preventDefault(); openKeyDialog(); });
  }
}

// ---------------- 탭 ----------------
function setTab(t) {
  S.tab = t;
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  $$(".panel").forEach((p) => (p.hidden = p.id !== `panel-${t}`));
  renderSidebar();
  const tabs = $(".tabs");
  if (tabs && tabs.getBoundingClientRect().top < 0) window.scrollTo({ top: window.scrollY + tabs.getBoundingClientRect().top - 80 });
}

function renderTabs() {
  const c = classCounts();
  $("#sCount").textContent = S.students.length;
  $("#aCount").textContent = c.total;
  const cur = currentStudent();
  $("#iCount").textContent = cur ? studentLiveItems(cur).length : 0;
  const dot = (tab, on) => {
    const b = $(`.tabs [data-tab="${tab}"]`);
    if (!b) return;
    let d = $(".dot", b);
    if (on && !d) { d = document.createElement("span"); d.className = "dot"; b.appendChild(d); }
    if (!on && d) d.remove();
  };
  dot("summary", S.batch.running);
  dot("student", cur?.inspect.state === "loading");
}

function renderAll() {
  renderSidebar();
  renderSummary();
  renderAllIssues();
  renderStudentInspect();
  renderData();
  renderTabs();
}

// ---------------- 규칙 점검 엔진 ----------------
const itemKey = (x) => [x.source, x.area, x.grade, x.subject, x.category, x.quote].join("|");

function runRuleCheck(student) {
  if (!student?.record) return;
  const prev = new Map(student.inspect.rule.map((x) => [itemKey(x), x]));
  const customTerms = parseCustomTerms($("#customTerms")?.value || "");
  student.inspect.rule = runRules(student.record, { customTerms }).map((x) => {
    const p = prev.get(itemKey(x));
    return p ? { ...x, done: p.done, ignored: p.ignored } : x;
  });
  student.inspect.ranAt = new Date();
}

// 학급·분반 전체 교차 점검 (학생 간 유사도 · 완전 동일 문장 · 자주 쓴 표현)
function runClassCrossChecks() {
  const analysis = runClassRules(S.students);
  S.classAnalysis = { pairs: analysis.pairs, commonPhrases: analysis.commonPhrases, totalChecked: analysis.totalChecked };
  const order = { 위반: 0, 주의: 1, 확인: 2 };
  const areaIdx = (a) => { const i = INSPECT_AREAS.indexOf(a); return i < 0 ? 99 : i; };
  for (const st of S.students) {
    const prev = new Map(st.inspect.rule.map((x) => [itemKey(x), x]));
    const own = st.inspect.rule.filter((x) => !x.cross);
    const cross = (analysis.perStudentIssues.get(st.id) || []).map((x) => {
      const p = prev.get(itemKey(x));
      return p ? { ...x, done: p.done, ignored: p.ignored } : x;
    });
    st.inspect.rule = [...own, ...cross].sort((a, b) => order[a.level] - order[b.level] || areaIdx(a.area) - areaIdx(b.area) || a.grade - b.grade);
  }
}

function runAllRuleChecks() {
  for (const st of S.students) runRuleCheck(st);
  runClassCrossChecks();
}

// ---------------- AI 정밀 점검 (단일 + 다중 순차 큐) ----------------
function dedupeAi(student, items) {
  const rules = student.inspect.rule;
  const entries = inspectEntries(student?.record || {});
  const n = (s) => String(s || "").replace(/\s/g, "");
  const bodyNorm = n(student.inspectText);
  return items.filter((a) => {
    // 글자 수·바이트 초과는 =LENB*2-LEN 기준 이내이면 위반이 아니므로 AI 오탐을 차단한다
    if (/글자\s?수|바이트|분량\s?초과|500자|300자/.test(`${a.category || ""} ${a.problem || ""}`)) {
      const lim = areaByteLimit(a.area);
      if (lim) {
        const matched = entries.filter((e) => e.area === a.area && (!a.grade || e.grade === a.grade) && (!a.subject || e.subject === a.subject || n(e.subject) === n(a.subject)));
        if (matched.length && matched.every((e) => neisBytes(e.text) <= lim)) return false;
      }
    }
    const q = n(a.quote);
    if (!q) return false;
    // AI가 원문에 없는 구절을 임의로 지어낸 경우 제외
    if (bodyNorm && q.length >= 2 && !bodyNorm.includes(q)) return false;
    return !rules.some((r) => r.area === a.area && (r.grade === a.grade || !a.grade) && r.category !== "영문 표기" && (q.includes(n(r.quote)) || n(r.quote).includes(q)) && n(r.quote).length >= 2);
  });
}

async function inspectStudentAI(student, { signal, silentToast = false } = {}) {
  if (!student?.inspectText?.trim()) throw new Error("점검할 생기부 데이터가 없습니다.");
  const I = student.inspect;
  I.state = "loading"; I.progress = 0; I.error = "";
  renderSidebar();
  if (S.tab === "summary") renderSummary();
  if (S.tab === "student" && S.currentId === student.id) renderStudentInspect();
  renderTabs();
  try {
    const ruleHits = I.rule.filter((x) => !x.ignored).map((x) => `${x.grade || ""}학년 ${I_AREA_LABEL[x.area] || x.area}${x.subject ? " " + x.subject : ""} · ${x.category}: ${x.quote}`);
    // 개인정보 보호: 파일명·학생번호는 AI 서버로 보내지 않고, 마스킹된 본문(inspectText)만 전송한다.
    const res = await fetch("/api/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ record: student.inspectText, instructions: $("#inspectGuide").value, ruleHits }),
      signal,
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      if (d.needKey) openKeyDialog();
      if (res.status === 401 || /API 키/.test(d.error || "")) setKeyState("bad");
      const err = new Error(d.error || `요청 실패 (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", result = null;
    while (!result) {
      const r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === "progress") {
          I.progress = ev.count;
          const t = $("#iProgText");
          if (t && S.currentId === student.id) t.textContent = `문제 구절 ${ev.count}건 정리 중…`;
          const bt = $("#batchProgDetail");
          if (bt && S.batch.currentId === student.id) bt.textContent = `${student.label} 정밀 점검 중 · 문제 구절 ${ev.count}건 정리 중…`;
        } else if (ev.type === "done") {
          result = ev;
        } else if (ev.type === "error") {
          const err = new Error(ev.message);
          err.status = ev.code || 0;
          throw err;
        }
      }
    }
    if (!result) throw new Error("AI 응답이 끊겼습니다. 다시 시도해 주세요.");
    const levels = new Set(LEVELS);
    I.ai = dedupeAi(student, result.items || []).map((x, i) => ({
      ...x, id: `a${i + 1}`, source: "AI", level: levels.has(x.level) ? x.level : "확인",
      grade: Number(x.grade) || 0, subject: x.subject || "", context: "",
    }));
    I.overview = result.overview || "";
    I.state = "done";
    if (!silentToast) toast(`${student.label} AI 정밀 점검에서 ${I.ai.length}건을 더 찾았습니다.`);
    return true;
  } catch (e) {
    if (e.name === "AbortError") {
      I.state = I.ai.length ? "done" : "idle";
      I.error = "";
      throw e;
    }
    I.state = "error"; I.error = e.message;
    if (!silentToast) toast(`${student.label} AI 점검 실패: ${e.message}`, true);
    throw e;
  } finally {
    renderSidebar();
    if (S.tab === "summary") renderSummary();
    if (S.tab === "all") renderAllIssues();
    if (S.tab === "student" && S.currentId === student.id) renderStudentInspect();
    renderTabs();
  }
}

async function runSingleInspectAI(student) {
  if (!student) return;
  if (S.batch.running) return toast("전체 AI 점검이 진행 중입니다. 완료되거나 중지한 뒤 실행하세요.", true);
  if (!hasAnyKey()) { toast("먼저 Gemini API 키를 설정하세요."); return openKeyDialog(); }
  if (student.inspect.ai.length && !confirm(`${student.label}의 기존 AI 점검 결과를 새 결과로 바꿉니다. 계속할까요?`)) return;
  try { await inspectStudentAI(student); } catch { /* 오류는 카드와 토스트에 이미 표시됨 */ }
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const id = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(id); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
  });
}

function stopBatchAI() {
  if (!S.batch.running) return;
  S.batch.abort?.abort();
}

async function runBatchAI(targets) {
  if (!targets.length) return toast("점검할 학생이 없습니다.");
  if (S.batch.running) return;
  if (!hasAnyKey()) { toast("먼저 Gemini API 키를 설정하세요."); return openKeyDialog(); }

  const ac = new AbortController();
  S.batch = { running: true, total: targets.length, done: 0, currentId: null, currentLabel: "", abort: ac };
  syncBatchBtn();
  renderSummary();
  renderTabs();

  let okCount = 0, failCount = 0, stoppedReason = "";
  for (let i = 0; i < targets.length; i++) {
    const st = targets[i];
    if (ac.signal.aborted) { stoppedReason = "사용자가 중지했습니다."; break; }
    S.batch.currentId = st.id;
    S.batch.currentLabel = st.label;
    syncBatchBtn();
    if (S.tab === "summary") renderSummary();
    try {
      await inspectStudentAI(st, { signal: ac.signal, silentToast: true });
      okCount++;
    } catch (e) {
      if (e.name === "AbortError") { stoppedReason = "사용자가 중지했습니다."; break; }
      failCount++;
      // 키 오류·하루 할당량 소진이면 남은 학생도 실패하므로 즉시 중단
      if (e.status === 401 || e.status === 403 || /API 키|오늘 쓸 수 있는 무료 요청/.test(e.message || "")) {
        stoppedReason = e.message;
        break;
      }
    }
    S.batch.done = i + 1;
    syncBatchBtn();
    if (S.tab === "summary") renderSummary();
    // 연속 요청 시 분당 한도(RPM) 완화용 짧은 대기
    if (i + 1 < targets.length && !ac.signal.aborted) {
      try { await sleepAbortable(1200, ac.signal); } catch { stoppedReason = "사용자가 중지했습니다."; break; }
    }
  }

  S.batch = { running: false, total: 0, done: 0, currentId: null, currentLabel: "", abort: null };
  renderAll();
  if (stoppedReason) {
    toast(`AI 일괄 점검 중단 (${okCount}명 완료${failCount ? `, ${failCount}명 실패` : ""}) — ${stoppedReason}`, failCount > 0);
  } else {
    toast(`AI 일괄 점검 완료: ${okCount}명 성공${failCount ? `, ${failCount}명 실패` : ""}.`, failCount > 0);
  }
}

// ---------------- 번호 수정 (숫자만 허용) ----------------
function editStudentNumber(student) {
  const next = prompt(`학생 번호를 숫자로 입력하세요 (예: 1, 15, 20301, 2-3-01)\n※ 개인정보 보호를 위해 이름은 입력할 수 없습니다.`, student.label.replace(/번$/, ""));
  if (next == null) return;
  const cleaned = cleanManualNumber(next);
  if (!cleaned) return toast("숫자와 하이픈(-)만 입력할 수 있습니다 (예: 1, 20301, 2-3-01).", true);
  const others = new Set(S.students.filter((s) => s.id !== student.id).map((s) => s.label));
  let finalLabel = cleaned;
  if (others.has(finalLabel)) {
    let seq = 2;
    while (others.has(`${cleaned} (${seq})`)) seq++;
    finalLabel = `${cleaned} (${seq})`;
  }
  student.label = finalLabel;
  student.safeFileId = toSafeFileId(finalLabel);
  student.noNumber = false;
  sortStudents();
  runClassCrossChecks();
  renderAll();
  toast(`학생 번호를 ‘${student.label}’(으)로 바꿨습니다.`);
}

function removeStudent(student) {
  if (S.batch.running) return toast("AI 일괄 점검 중에는 학생을 삭제할 수 없습니다.", true);
  if (!confirm(`${student.label}의 생기부와 점검 결과를 목록에서 삭제할까요?`)) return;
  S.students = S.students.filter((s) => s.id !== student.id);
  if (!S.students.length) {
    S.currentId = null;
    S.classAnalysis = { pairs: [], commonPhrases: [], totalChecked: 0 };
    $("#workspace").hidden = true;
    $("#landing").hidden = false;
    return;
  }
  if (S.currentId === student.id) S.currentId = S.students[0].id;
  runClassCrossChecks();
  renderAll();
  toast(`${student.label}을(를) 목록에서 삭제했습니다.`);
}

// ---------------- 패널 1: 학급 요약 ----------------
function renderSummary() {
  const p = $("#panel-summary"); if (!p) return;
  if (!S.students.length) { p.innerHTML = ""; return; }
  const c = classCounts();
  const f = S.summaryFilter;
  const q = f.q.trim();

  const noticeHtml = (() => {
    const n = S.uploadNotice;
    if (!n) return "";
    const msgs = [];
    if (n.neisFiles) msgs.push(`나이스 엑셀 ${n.neisFiles}개에서 성명·학생개인번호 등 개인정보 열을 자동 제외하고 학생 번호별로 ${n.neisStudents}명${n.neisMerged ? `(+기존 ${n.neisMerged}건 통합)` : ""}을 불러왔습니다.`);
    if (n.neisInlineMasked) msgs.push(`본문 안에서 학생 명단의 성명과 일치한 표현 ${n.neisInlineMasked}곳을 ○로 가리고 ‘본문 속 개인정보’로 표시했습니다.`);
    if (n.neisMissing) msgs.push(`기록이 비어 있는 재학생 ${n.neisMissing}건은 ‘미입력(확인)’으로 포함했습니다.`);
    if (n.neisSkippedEmpty) msgs.push(`전출·빈 행 ${n.neisSkippedEmpty}건은 건너뛰었습니다.`);
    if (n.sanitized) msgs.push(`파일명에 문자가 포함된 ${n.sanitized}건은 개인정보 보호를 위해 숫자만 남기거나 익명 번호로 자동 가림 처리했습니다.`);
    if (n.noNumber) msgs.push(`번호가 없는 자료 ${n.noNumber}건은 ‘미지정’으로 표시했습니다. 번호 옆 연필 아이콘으로 학생 번호를 지정할 수 있습니다.`);
    if (n.duplicate) msgs.push(`중복된 번호 ${n.duplicate}건에는 (2) 등을 붙여 구분했습니다.`);
    if (n.failed?.length) msgs.push(`읽기 실패 ${n.failed.length}건: ${n.failed.map((x) => `${x.label}(${x.reason})`).join(", ")}`);
    return msgs.length ? `<div class="warnbox">${icon("shield")}<span>${msgs.map(esc).join(" ")}</span><button class="btn-ghost xs" id="closeNotice" type="button">닫기</button></div>` : "";
  })();

  const batchBanner = S.batch.running ? `
    <div class="card batch-banner">
      <div class="batch-banner-top">
        <span class="spin"></span>
        <b>AI 일괄 정밀 점검 진행 중 (${S.batch.done} / ${S.batch.total}명 완료)</b>
        <span class="grow"></span>
        <button class="btn-ghost sm danger" id="stopBatchTop" type="button">${icon("stop")}중지</button>
      </div>
      <div class="bar"><div style="width:${S.batch.total ? Math.round((S.batch.done / S.batch.total) * 100) : 0}%"></div></div>
      <small id="batchProgDetail">${S.batch.currentLabel ? `${esc(S.batch.currentLabel)} 정밀 점검 중…` : "준비 중…"} · 이미 완료된 학생의 결과는 중지해도 그대로 유지됩니다.</small>
    </div>` : "";

  let rows = S.students.map((st) => ({ st, cnt: studentCounts(st) }));
  if (q) rows = rows.filter(({ st }) => st.label.includes(q));
  if (f.status === "bad") rows = rows.filter(({ cnt }) => cnt.bad > 0);
  if (f.status === "noai") rows = rows.filter(({ st }) => st.inspect.state !== "done");
  if (f.status === "undone") rows = rows.filter(({ cnt }) => cnt.total > cnt.done);
  if (f.status === "error") rows = rows.filter(({ st }) => st.inspect.state === "error");

  if (f.sort === "bad") rows.sort((a, b) => b.cnt.bad - a.cnt.bad || b.cnt.total - a.cnt.total || compareStudentLabels(a.st.label, b.st.label));
  else if (f.sort === "total") rows.sort((a, b) => b.cnt.total - a.cnt.total || b.cnt.bad - a.cnt.bad || compareStudentLabels(a.st.label, b.st.label));
  else rows.sort((a, b) => compareStudentLabels(a.st.label, b.st.label));

  const selectedCount = S.students.filter((s) => s.selected).length;
  const allChecked = rows.length > 0 && rows.every(({ st }) => st.selected);
  const badStudents = S.students.filter((st) => studentCounts(st).bad > 0).length;

  p.innerHTML = `
    ${noticeHtml}
    ${batchBanner}
    <div class="card i-summary">
      <div class="i-stats">
        <div class="i-stat bad"><small>전체 위반</small><b>${c.bad}</b><em>${badStudents}명에서 발견</em></div>
        <div class="i-stat warn"><small>전체 주의</small><b>${c.warn}</b><em>수정 권장</em></div>
        <div class="i-stat info"><small>전체 확인</small><b>${c.info}</b><em>교사 판단 필요</em></div>
        <div class="i-stat"><small>처리 완료</small><b>${c.done}<span>/${c.total}</span></b><em>AI 완료 ${c.aiDone}/${S.students.length}명</em></div>
      </div>
      <div class="i-actions">
        <button class="btn-ghost sm" id="sumRuleAll" type="button">${icon("refresh")}전체 규칙 점검 다시</button>
        <button class="btn-primary sm" id="sumAiSel" type="button" ${S.batch.running || !selectedCount ? "disabled" : ""}>${icon("sparkle")}선택 ${selectedCount}명 AI 정밀 점검</button>
        <span class="grow"></span>
        <button class="btn-ghost sm" id="sumXlsx" type="button">${icon("download")}통합 엑셀(.xlsx)</button>
        <button class="btn-ghost sm" id="sumPrint" type="button">${icon("print")}학급 리포트 인쇄·PDF</button>
      </div>
      <p class="hint" style="text-align:left;margin:8px 0 0">기준: 2026학년도 학교생활기록부 기재요령(고등학교)·현장점검 도움자료·학교 표현 규정. 통합 엑셀에는 <b>학급요약 · 전체점검결과 · 중복문구 · 자주쓴표현 · 학생별 시트</b>가 모두 포함됩니다.</p>
    </div>

    <div class="card q-toolbar">
      <div class="cat-filter" id="sumStatus">
        <button type="button" data-st="all" class="${f.status === "all" ? "on" : ""}">전체 <i>${S.students.length}</i></button>
        <button type="button" data-st="bad" class="${f.status === "bad" ? "on" : ""}"><span class="lv-dot bad"></span>위반 있음 <i>${badStudents}</i></button>
        <button type="button" data-st="noai" class="${f.status === "noai" ? "on" : ""}">AI 미완료 <i>${S.students.length - c.aiDone}</i></button>
        <button type="button" data-st="undone" class="${f.status === "undone" ? "on" : ""}">미처리 남음 <i>${S.students.filter((st) => { const sc = studentCounts(st); return sc.total > sc.done; }).length}</i></button>
        ${c.aiErr ? `<button type="button" data-st="error" class="${f.status === "error" ? "on" : ""}">AI 오류 <i>${c.aiErr}</i></button>` : ""}
      </div>
      <div class="q-tools">
        <input class="search" id="sumSearch" placeholder="학생 번호 검색 (예: 3, 20301)" value="${esc(f.q)}" />
        <select id="sumSort" aria-label="정렬 기준">
          <option value="no" ${f.sort === "no" ? "selected" : ""}>번호순</option>
          <option value="bad" ${f.sort === "bad" ? "selected" : ""}>위반 많은순</option>
          <option value="total" ${f.sort === "total" ? "selected" : ""}>지적 많은순</option>
        </select>
        <button class="btn-ghost sm" id="sumAddBtn" type="button">${icon("upload")}파일 추가</button>
      </div>
    </div>

    <div class="sum-tbl-wrap">
      <table class="sum-tbl">
        <thead>
          <tr>
            <th style="width:36px"><input type="checkbox" id="sumChkAll" ${allChecked ? "checked" : ""} aria-label="표시된 학생 전체 선택" /></th>
            <th>학생 번호</th>
            <th>추출 정보</th>
            <th class="num">위반</th>
            <th class="num">주의</th>
            <th class="num">확인</th>
            <th class="num">처리</th>
            <th>AI 정밀 점검</th>
            <th style="text-align:right">작업</th>
          </tr>
        </thead>
        <tbody>
          ${rows.length ? rows.map(({ st, cnt }) => {
            const I = st.inspect;
            const aiHtml = I.state === "loading"
              ? `<span class="badge accent">점검 중${I.progress ? ` (${I.progress}건)` : "…"}</span>`
              : I.state === "done"
                ? `<span class="badge ok">완료 (+${I.ai.length})</span>${I.overview ? `<div class="ov-cell" style="margin-top:4px">${esc(I.overview)}</div>` : ""}`
                : I.state === "error"
                  ? `<span class="badge bad" title="${esc(I.error)}">실패</span><div class="ov-cell" style="margin-top:4px;color:var(--bad)">${esc(I.error.slice(0, 70))}</div>`
                  : `<span class="badge">규칙만 완료</span>`;
            const r = st.record;
            const bs = studentByteStats(r);
            const areaCounts = [
              r.seteuk.length ? `세특 ${r.seteuk.length}` : "",
              r.creative.filter((x) => x.text).length ? `창체 ${r.creative.filter((x) => x.text).length}` : "",
              r.behavior.length ? `행특 ${r.behavior.length}` : "",
              r.reading?.length ? `독서 ${r.reading.length}` : "",
              r.attendance?.length ? `출결 ${r.attendance.length}` : "",
            ].filter(Boolean);
            const byteTag = bs ? `${bs.maxBytes.toLocaleString()}B (${Math.round(bs.maxRatio * 100)}%)` : "";
            const metaParts = [
              r.meta.pages ? `${r.meta.pages}쪽` : SOURCE_LABEL[r.meta.source] || "",
              r.meta.pages ? `세특 ${r.seteuk.length}` : (areaCounts.slice(0, 2).join(" · ") || "텍스트"),
              byteTag,
              r.meta.masked ? `마스킹 ${r.meta.masked}` : "",
            ].filter(Boolean).join(" · ");
            return `<tr class="${st.id === S.currentId ? "is-cur" : ""}" data-sid="${st.id}">
              <td><input type="checkbox" data-act="sel" ${st.selected ? "checked" : ""} aria-label="${esc(st.label)} 선택" /></td>
              <td>
                <div class="stu-cell">
                  <button type="button" class="stu-link" data-act="open">${esc(st.label)}</button>
                  <button type="button" class="edit-no" data-act="rename" title="학생 번호 수정">${icon("edit")}</button>
                  ${st.noNumber ? `<span class="badge warn" title="파일명에 숫자가 없어 자동 부여됨">번호 필요</span>` : ""}
                </div>
              </td>
              <td><span style="font-size:12.5px;color:var(--text-3)">${esc(metaParts)}</span></td>
              <td class="num"><span class="cnt-num ${cnt.bad ? "bad" : "zero"}">${cnt.bad}</span></td>
              <td class="num"><span class="cnt-num ${cnt.warn ? "warn" : "zero"}">${cnt.warn}</span></td>
              <td class="num"><span class="cnt-num ${cnt.info ? "info" : "zero"}">${cnt.info}</span></td>
              <td class="num" style="font-size:12.5px;color:var(--text-2)">${cnt.done}/${cnt.total}</td>
              <td>${aiHtml}</td>
              <td>
                <div class="act-cell">
                  <button class="btn-ghost xs" type="button" data-act="open">상세</button>
                  <button class="btn-ghost xs" type="button" data-act="ai" ${S.batch.running || I.state === "loading" ? "disabled" : ""}>${I.state === "done" ? "AI 다시" : "AI"}</button>
                  <button class="btn-ghost xs" type="button" data-act="xlsx" title="이 학생 결과 엑셀 저장">엑셀</button>
                  <button class="btn-ghost xs danger" type="button" data-act="del" title="목록에서 제거" aria-label="${esc(st.label)} 삭제">${icon("trash")}</button>
                </div>
              </td>
            </tr>`;
          }).join("") : `<tr><td colspan="9" style="text-align:center;padding:36px;color:var(--text-3)">조건에 맞는 학생이 없습니다.</td></tr>`}
        </tbody>
      </table>
    </div>
    ${(S.classAnalysis.pairs.length || S.classAnalysis.commonPhrases.length) ? `
    <div class="cross-grid">
      <div class="card cross-card">
        <div class="sec-head">
          <h3>학생 간 유사·중복 기록</h3>
          <span class="sub">35% 이상 겹치는 쌍 ${S.classAnalysis.pairs.length}건</span>
        </div>
        ${S.classAnalysis.pairs.length ? `<div class="cross-list">${S.classAnalysis.pairs.slice(0, 25).map((pr) => `
          <div class="cross-row">
            <span class="badge ${pr.sim >= 0.7 ? "warn" : ""}">${Math.round(pr.sim * 100)}%</span>
            <span class="badge">${esc(I_AREA_LABEL[pr.area] || pr.area)}${pr.subject ? ` · ${esc(pr.subject)}` : ""}</span>
            <button type="button" class="stu-link" data-jump="${pr.aId}">${esc(pr.aLabel)}</button>
            <span class="muted">↔</span>
            <button type="button" class="stu-link" data-jump="${pr.bId}">${esc(pr.bLabel)}</button>
          </div>`).join("")}${S.classAnalysis.pairs.length > 25 ? `<p class="hint" style="margin:8px 0 0">외 ${S.classAnalysis.pairs.length - 25}건은 통합 엑셀 ‘중복문구’ 시트에서 모두 확인할 수 있습니다.</p>` : ""}</div>`
          : `<p class="hint" style="text-align:left;margin:0">35% 이상 겹치는 학생 간 기록이 없습니다.</p>`}
      </div>
      <div class="card cross-card">
        <div class="sec-head">
          <h3>학급 자주 쓴 표현</h3>
          <span class="sub">대상 ${S.classAnalysis.totalChecked}명 중 20% 이상 반복 · ${S.classAnalysis.commonPhrases.length}건</span>
        </div>
        ${S.classAnalysis.commonPhrases.length ? `<div class="cross-list">${S.classAnalysis.commonPhrases.slice(0, 20).map((cp) => `
          <div class="cross-row">
            <span class="badge accent">${cp.count}명 (${Math.round(cp.ratio * 100)}%)</span>
            <span class="cross-phrase">${esc(cp.phrase)}</span>
          </div>`).join("")}${S.classAnalysis.commonPhrases.length > 20 ? `<p class="hint" style="margin:8px 0 0">외 ${S.classAnalysis.commonPhrases.length - 20}건은 통합 엑셀 ‘자주쓴표현’ 시트에서 확인할 수 있습니다.</p>` : ""}</div>`
          : `<p class="hint" style="text-align:left;margin:0">다수 학생에게 반복된 상투적 표현이 발견되지 않았습니다.</p>`}
      </div>
    </div>` : ""}`;

  $$("[data-jump]", p).forEach((b) => { b.onclick = () => selectStudent(b.dataset.jump, "student"); });

  $("#closeNotice")?.addEventListener("click", () => { S.uploadNotice = null; renderSummary(); });
  $("#stopBatchTop")?.addEventListener("click", stopBatchAI);
  $("#sumRuleAll").onclick = () => { runAllRuleChecks(); renderAll(); toast(`전체 ${S.students.length}명 규칙 점검을 다시 실행했습니다.`); };
  $("#sumAiSel").onclick = () => {
    const targets = S.students.filter((s) => s.selected);
    const doneInSel = targets.filter((s) => s.inspect.state === "done").length;
    if (doneInSel === targets.length && !confirm(`선택한 ${targets.length}명 모두 이미 AI 점검을 완료했습니다. 다시 점검할까요?`)) return;
    const toRun = doneInSel > 0 && doneInSel < targets.length && confirm(`선택한 ${targets.length}명 중 이미 AI 완료된 ${doneInSel}명은 건너뛰고 미점검 ${targets.length - doneInSel}명만 점검할까요?\n(취소를 누르면 선택한 ${targets.length}명 전체를 다시 점검합니다)`)
      ? targets.filter((s) => s.inspect.state !== "done")
      : targets;
    runBatchAI(toRun);
  };
  $("#sumXlsx").onclick = exportBatchXlsx;
  $("#sumPrint").onclick = printBatchReport;
  $("#sumAddBtn").onclick = () => $("#addFileInput").click();
  $("#sumStatus").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.status = b.dataset.st; renderSummary(); };
  $("#sumSearch").oninput = (e) => { f.q = e.target.value; const pos = e.target.selectionStart; renderSummary(); const s = $("#sumSearch"); s.focus(); s.setSelectionRange(pos, pos); };
  $("#sumSort").onchange = (e) => { f.sort = e.target.value; renderSummary(); };
  $("#sumChkAll").onchange = (e) => {
    const on = e.target.checked;
    rows.forEach(({ st }) => { st.selected = on; });
    renderSummary();
  };
  const tbody = $(".sum-tbl tbody", p);
  tbody.onclick = (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.tagName === "INPUT") return;
    const tr = btn.closest("tr[data-sid]");
    const st = S.students.find((s) => s.id === tr?.dataset.sid);
    if (!st) return;
    const act = btn.dataset.act;
    if (act === "open") selectStudent(st.id, "student");
    if (act === "ai") runSingleInspectAI(st);
    if (act === "xlsx") exportStudentXlsx(st);
    if (act === "rename") editStudentNumber(st);
    if (act === "del") removeStudent(st);
  };
  tbody.onchange = (e) => {
    const chk = e.target.closest('input[data-act="sel"]');
    if (!chk) return;
    const tr = chk.closest("tr[data-sid]");
    const st = S.students.find((s) => s.id === tr?.dataset.sid);
    if (st) { st.selected = chk.checked; renderSummary(); }
  };
}

// ---------------- 점검 카드 공통 ----------------
function highlight(text, quotes) {
  const spans = [];
  for (const q of new Set(quotes.filter(Boolean))) {
    let i = text.indexOf(q);
    while (i >= 0) { spans.push([i, i + q.length]); i = text.indexOf(q, i + q.length); }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const s of spans) { const l = merged[merged.length - 1]; if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else merged.push([...s]); }
  let html = "", pos = 0;
  for (const [a, b] of merged) { html += esc(text.slice(pos, a)) + `<mark>${esc(text.slice(a, b))}</mark>`; pos = b; }
  return html + esc(text.slice(pos));
}

function entryOf(student, x) {
  const entries = inspectEntries(student?.record || {});
  return entries.find((e) => e.area === x.area && (!x.grade || e.grade === x.grade) && (!x.subject || e.subject === x.subject || e.subject.replace(/\s/g, "") === x.subject.replace(/\s/g, "")))
    || entries.find((e) => e.area === x.area && e.text.includes(x.quote));
}

const where = (x) => [x.grade ? `${x.grade}학년` : "", I_AREA_LABEL[x.area] || x.area, x.subject].filter(Boolean).join(" · ");

function iCard(x, student, { showStudentBadge = false } = {}) {
  const ctxHtml = x.context ? highlight(x.context, [x.quote]) : "";
  return `<article class="card icard lv-${LEVEL_CLS[x.level]} ${x.done ? "done" : ""} ${x.ignored ? "ignored" : ""}" data-sid="${student.id}" data-id="${x.id}">
    <div class="q-meta">
      ${showStudentBadge ? `<button type="button" class="badge stu-tag" data-act="jump" title="${esc(student.label)} 상세 점검으로 이동">${esc(student.label)}</button>` : ""}
      <span class="lv ${LEVEL_CLS[x.level]}">${esc(x.level)}</span>
      <b class="icat">${esc(x.category)}</b>
      <span class="badge">${esc(where(x))}</span>
      <span class="src-tag ${x.source === "AI" ? "ai" : ""}">${x.source === "AI" ? "AI" : "규칙"}</span>
      <span class="grow"></span>
      <label class="chk"><input type="checkbox" data-act="done" ${x.done ? "checked" : ""}/>처리 완료</label>
    </div>
    <p class="iquote">${ctxHtml || `<mark>${esc(x.quote)}</mark>`}</p>
    <p class="iprob">${esc(x.problem)}</p>
    <div class="ifix"><span>${icon("wand")}수정 방향</span><p>${esc(x.fix)}</p></div>
    <div class="q-actions">
      <small class="basis">${icon("book")}${esc(x.basis)}</small>
      <span class="grow"></span>
      <button class="btn-ghost sm" data-act="orig" type="button">원문 보기</button>
      <button class="btn-ghost sm" data-act="ignore" type="button">${x.ignored ? "제외 취소" : "해당 없음(제외)"}</button>
    </div>
    <div class="iorig" hidden></div>
  </article>`;
}

function emptyBlock(ic, title, sub) {
  return `<div class="card empty"><div class="big">${icon(ic)}</div><b>${title}</b><p>${sub}</p></div>`;
}

function handleCardEvent(e, onRefresh) {
  const b = e.target.closest("[data-act]"); if (!b) return;
  if (e.type === "click" && b.tagName === "INPUT") return;
  const card = b.closest(".icard");
  const student = S.students.find((s) => s.id === card?.dataset.sid);
  if (!student) return;
  const x = studentItems(student).find((i) => i.id === card.dataset.id);
  if (!x) return;
  const act = b.dataset.act;
  if (act === "jump") { selectStudent(student.id, "student"); return; }
  if (act === "done") {
    x.done = b.checked;
    card.classList.toggle("done", x.done);
    renderSidebar();
    renderTabs();
    const doneEl = $("#iDoneN");
    if (doneEl && S.tab === "student" && S.currentId === student.id) {
      const sc = studentCounts(student);
      doneEl.innerHTML = `${sc.done}<span>/${sc.total}</span>`;
    }
    return;
  }
  if (act === "ignore") {
    x.ignored = !x.ignored;
    onRefresh();
    renderSidebar();
    renderTabs();
    return;
  }
  if (act === "orig") {
    const box = $(".iorig", card);
    if (!box.hidden) { box.hidden = true; b.textContent = "원문 보기"; return; }
    const en = entryOf(student, x);
    const quotes = studentItems(student).filter((i) => i.area === x.area && i.grade === x.grade && i.subject === x.subject).map((i) => i.quote);
    box.innerHTML = en ? `<small>${esc(student.label)} · ${esc(where(x))} 원문 · ${en.text.length.toLocaleString()}자</small><p>${highlight(en.text, quotes)}</p>` : `<p class="muted">원문을 찾지 못했습니다.</p>`;
    box.hidden = false; b.textContent = "원문 닫기";
  }
}

// ---------------- 패널 2: 전체 지적 모아보기 ----------------
function renderAllIssues() {
  const p = $("#panel-all"); if (!p) return;
  if (!S.students.length) { p.innerHTML = ""; return; }
  const f = S.allFilter, q = f.q.trim();
  const liveAll = allClassLiveItems();
  const cnt = (lv) => liveAll.filter((x) => x.level === lv).length;
  const areas = INSPECT_AREAS.filter((a) => allClassItems().some((x) => x.area === a));

  const list = allClassItems().filter((x) => {
    const st = x._student;
    return (f.student === "all" || st.id === f.student)
      && (f.level === "all" || x.level === f.level)
      && (f.area === "all" || x.area === f.area)
      && (f.source === "all" || x.source === f.source)
      && (!f.hideDone || (!x.done && !x.ignored))
      && (!q || [st.label, x.quote, x.category, x.problem, x.subject, x.fix].join(" ").includes(q));
  }).sort((a, b) =>
    LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)
    || compareStudentLabels(a._student.label, b._student.label)
    || INSPECT_AREAS.indexOf(a.area) - INSPECT_AREAS.indexOf(b.area)
    || a.grade - b.grade
  );

  p.innerHTML = `
    <div class="card q-toolbar">
      <div class="cat-filter" id="allLevel">
        <button type="button" data-lv="all" class="${f.level === "all" ? "on" : ""}">전체 <i>${liveAll.length}</i></button>
        ${LEVELS.map((lv) => `<button type="button" data-lv="${lv}" class="${f.level === lv ? "on" : ""}"><span class="lv-dot ${LEVEL_CLS[lv]}"></span>${lv} <i>${cnt(lv)}</i></button>`).join("")}
      </div>
      <div class="q-tools">
        <input class="search" id="allSearch" placeholder="번호·구절·유형·과목 검색" value="${esc(f.q)}" />
        <select id="allStudent" aria-label="학생 필터">
          <option value="all">모든 학생 (${S.students.length}명)</option>
          ${S.students.map((st) => `<option value="${st.id}" ${f.student === st.id ? "selected" : ""}>${esc(st.label)} (${studentLiveItems(st).length}건)</option>`).join("")}
        </select>
        <select id="allArea" aria-label="영역 필터">
          <option value="all">모든 영역</option>
          ${areas.map((a) => `<option value="${esc(a)}" ${f.area === a ? "selected" : ""}>${esc(I_AREA_LABEL[a] || a)}</option>`).join("")}
        </select>
        <select id="allSource" aria-label="점검 방식">
          <option value="all">규칙 + AI</option>
          <option value="규칙" ${f.source === "규칙" ? "selected" : ""}>규칙만</option>
          <option value="AI" ${f.source === "AI" ? "selected" : ""}>AI만</option>
        </select>
        <label class="switch"><input type="checkbox" id="allHideDone" ${f.hideDone ? "checked" : ""} /><span></span>처리·제외 숨기기</label>
      </div>
    </div>
    <div id="allList">
      ${list.length
        ? list.map((x) => iCard(x, x._student, { showStudentBadge: true })).join("")
        : allClassItems().length
          ? emptyBlock("search", "조건에 맞는 항목이 없습니다", "필터를 바꿔 보세요.")
          : emptyBlock("check", "모든 학생에서 규칙 점검 문제가 발견되지 않았습니다", "AI 정밀 점검으로 문맥·오타·어법까지 확인해 보세요.")}
    </div>`;

  $("#allLevel").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.level = b.dataset.lv; renderAllIssues(); };
  $("#allSearch").oninput = (e) => { f.q = e.target.value; const pos = e.target.selectionStart; renderAllIssues(); const s = $("#allSearch"); s.focus(); s.setSelectionRange(pos, pos); };
  $("#allStudent").onchange = (e) => { f.student = e.target.value; renderAllIssues(); };
  $("#allArea").onchange = (e) => { f.area = e.target.value; renderAllIssues(); };
  $("#allSource").onchange = (e) => { f.source = e.target.value; renderAllIssues(); };
  $("#allHideDone").onchange = (e) => { f.hideDone = e.target.checked; renderAllIssues(); };
  $("#allList").onclick = (e) => handleCardEvent(e, () => { renderAllIssues(); renderSummary(); });
  $("#allList").onchange = (e) => handleCardEvent(e, () => { renderAllIssues(); renderSummary(); });
}

// ---------------- 학생 전환 바 (학생별 점검 / 추출 데이터 공용) ----------------
function studentBarHtml(student, { withExport = true } = {}) {
  const idx = S.students.findIndex((s) => s.id === student.id);
  const prev = idx > 0 ? S.students[idx - 1] : null;
  const next = idx >= 0 && idx < S.students.length - 1 ? S.students[idx + 1] : null;
  return `<div class="card stu-bar">
    <button class="btn-ghost sm" type="button" data-nav="prev" ${prev ? "" : "disabled"} title="이전 학생">${icon("prev")}${prev ? esc(prev.label) : "이전"}</button>
    <div class="stu-cur">
      <select id="stuSelect" aria-label="학생 선택">
        ${S.students.map((st) => `<option value="${st.id}" ${st.id === student.id ? "selected" : ""}>${esc(st.label)} (위반 ${studentCounts(st).bad} · 전체 ${studentCounts(st).total})</option>`).join("")}
      </select>
      <button class="btn-ghost xs" type="button" data-nav="rename" title="학생 번호 수정">${icon("edit")}번호 수정</button>
    </div>
    <button class="btn-ghost sm" type="button" data-nav="next" ${next ? "" : "disabled"} title="다음 학생">${next ? esc(next.label) : "다음"}${icon("next")}</button>
    <span class="grow"></span>
    ${withExport ? `
      <button class="btn-ghost sm" type="button" data-nav="xlsx">${icon("download")}이 학생 엑셀</button>
      <button class="btn-ghost sm" type="button" data-nav="print">${icon("print")}인쇄·PDF</button>
    ` : ""}
  </div>`;
}

function bindStudentBar(container, student, tabName) {
  const idx = S.students.findIndex((s) => s.id === student.id);
  $("#stuSelect", container)?.addEventListener("change", (e) => selectStudent(e.target.value, tabName));
  $$("[data-nav]", container).forEach((b) => {
    b.onclick = () => {
      const nav = b.dataset.nav;
      if (nav === "prev" && idx > 0) selectStudent(S.students[idx - 1].id, tabName);
      if (nav === "next" && idx < S.students.length - 1) selectStudent(S.students[idx + 1].id, tabName);
      if (nav === "rename") editStudentNumber(student);
      if (nav === "xlsx") exportStudentXlsx(student);
      if (nav === "print") printStudentReport(student);
    };
  });
}

// ---------------- 패널 3: 학생별 점검 결과 ----------------
function studentFiltered(student) {
  const f = student.inspect.filter, q = f.q.trim();
  return studentItems(student).filter((x) =>
    (f.level === "all" || x.level === f.level)
    && (f.area === "all" || x.area === f.area)
    && (f.source === "all" || x.source === f.source)
    && (!f.hideDone || (!x.done && !x.ignored))
    && (!q || [x.quote, x.category, x.problem, x.subject, x.fix].join(" ").includes(q))
  ).sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || INSPECT_AREAS.indexOf(a.area) - INSPECT_AREAS.indexOf(b.area) || a.grade - b.grade);
}

function renderStudentInspect() {
  const p = $("#panel-student"); if (!p) return;
  const st = currentStudent();
  if (!st) { p.innerHTML = ""; return; }
  const I = st.inspect;
  const sc = studentCounts(st);
  const list = studentFiltered(st);
  const areas = INSPECT_AREAS.filter((a) => studentItems(st).some((x) => x.area === a));

  const aiBlock = I.state === "loading"
    ? `<div class="card progress"><b>${esc(st.label)} AI 정밀 점검 중</b><div class="bar indet"><div></div></div><p id="iProgText">${I.progress ? `문제 구절 ${I.progress}건 정리 중…` : "모든 문장을 기재요령·표현 규정·맞춤법 기준으로 읽는 중…"}</p><small>기록 분량에 따라 1~3분 걸릴 수 있습니다. 그동안 아래 규칙 점검 결과를 먼저 확인하세요.</small></div>`
    : I.state === "error"
      ? `<div class="card warnbox">${icon("alert")} AI 정밀 점검 실패: ${esc(I.error)} <button class="btn-ghost sm" id="iRetry" type="button" ${S.batch.running ? "disabled" : ""}>${icon("refresh")}다시 시도</button></div>`
      : I.overview
        ? `<div class="card sec"><div class="sec-head"><h3>${icon("sparkle")}AI 점검 총평 (${esc(st.label)})</h3><span class="sub">AI 추가 발견 ${I.ai.length}건</span><div class="right"><button class="btn-ghost sm" id="iRunAi" type="button" ${S.batch.running ? "disabled" : ""}>${icon("refresh")}AI 다시 점검</button></div></div><p style="margin:0;color:var(--text-2)">${esc(I.overview)}</p></div>`
        : `<div class="card ai-cta"><div><b>${esc(st.label)} AI 정밀 점검으로 더 찾아보기</b><p>규칙으로는 못 잡는 문맥상 문제(돌려 쓴 대회·수상, 과장·단순 나열, 학생이 쓴 듯한 문장, 영역 부적합)와 <b>오타·맞춤법·어법·비문</b>을 찾습니다. 왼쪽 ‘추가 점검 지침’도 함께 적용됩니다.</p></div><button class="btn-primary" id="iRunAi" type="button" ${S.batch.running ? "disabled" : ""}>${icon("sparkle")}AI 정밀 점검</button></div>`;

  p.innerHTML = `
    ${studentBarHtml(st, { withExport: true })}
    <div class="card i-summary">
      <div class="i-stats">
        <div class="i-stat bad"><small>위반</small><b>${sc.bad}</b><em>기재 불가</em></div>
        <div class="i-stat warn"><small>주의</small><b>${sc.warn}</b><em>수정 권장</em></div>
        <div class="i-stat info"><small>확인</small><b>${sc.info}</b><em>사람이 판단</em></div>
        <div class="i-stat"><small>처리 완료</small><b id="iDoneN">${sc.done}<span>/${sc.total}</span></b><em>체크한 항목</em></div>
      </div>
      <div class="i-actions">
        <button class="btn-ghost sm" id="iRerun" type="button">${icon("refresh")}규칙 점검 다시</button>
        <button class="btn-ghost sm" id="iGoData" type="button">${icon("file")}추출 데이터 · 전송 텍스트 보기</button>
      </div>
      <p class="hint" style="text-align:left;margin:8px 0 0">${esc(st.label)} · 규칙 점검 ${I.rule.length}건${I.state === "done" ? ` · AI 정밀 점검 ${I.ai.length}건` : ""} · 자동 점검은 보조 도구이니 최종 판단은 원본(NEIS)으로 확인하세요.</p>
    </div>
    ${aiBlock}
    <div class="card q-toolbar">
      <div class="cat-filter" id="iLevel">
        <button type="button" data-lv="all" class="${I.filter.level === "all" ? "on" : ""}">전체 <i>${sc.total}</i></button>
        ${LEVELS.map((lv) => `<button type="button" data-lv="${lv}" class="${I.filter.level === lv ? "on" : ""}"><span class="lv-dot ${LEVEL_CLS[lv]}"></span>${lv} <i>${lv === "위반" ? sc.bad : lv === "주의" ? sc.warn : sc.info}</i></button>`).join("")}
      </div>
      <div class="q-tools">
        <input class="search" id="iSearch" placeholder="구절·유형·과목 검색" value="${esc(I.filter.q)}" />
        <select id="iArea" aria-label="영역 필터"><option value="all">모든 영역</option>${areas.map((a) => `<option value="${esc(a)}" ${I.filter.area === a ? "selected" : ""}>${esc(I_AREA_LABEL[a] || a)}</option>`).join("")}</select>
        <select id="iSource" aria-label="점검 방식"><option value="all">규칙 + AI</option><option value="규칙" ${I.filter.source === "규칙" ? "selected" : ""}>규칙만</option><option value="AI" ${I.filter.source === "AI" ? "selected" : ""}>AI만</option></select>
        <label class="switch"><input type="checkbox" id="iHideDone" ${I.filter.hideDone ? "checked" : ""} /><span></span>처리·제외 숨기기</label>
      </div>
    </div>
    <div id="iList">${list.length
      ? list.map((x) => iCard(x, st)).join("")
      : studentItems(st).length
        ? emptyBlock("search", "조건에 맞는 항목이 없습니다", "필터를 바꿔 보세요.")
        : emptyBlock("check", `${esc(st.label)} 규칙 점검에서 문제를 찾지 못했습니다`, "AI 정밀 점검으로 문맥·오타·어법까지 확인해 보세요.")}</div>`;

  bindStudentBar(p, st, "student");
  $("#iRunAi")?.addEventListener("click", () => runSingleInspectAI(st));
  $("#iRetry")?.addEventListener("click", () => runSingleInspectAI(st));
  $("#iRerun").onclick = () => { runRuleCheck(st); runClassCrossChecks(); renderAll(); toast(`${st.label} 규칙 점검을 다시 했습니다 (${st.inspect.rule.length}건).`); };
  $("#iGoData").onclick = () => setTab("data");
  $("#iLevel").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; I.filter.level = b.dataset.lv; renderStudentInspect(); };
  $("#iSearch").oninput = (e) => { I.filter.q = e.target.value; const pos = e.target.selectionStart; renderStudentInspect(); const s = $("#iSearch"); s.focus(); s.setSelectionRange(pos, pos); };
  $("#iArea").onchange = (e) => { I.filter.area = e.target.value; renderStudentInspect(); };
  $("#iSource").onchange = (e) => { I.filter.source = e.target.value; renderStudentInspect(); };
  $("#iHideDone").onchange = (e) => { I.filter.hideDone = e.target.checked; renderStudentInspect(); };
  $("#iList").onclick = (e) => handleCardEvent(e, () => { renderStudentInspect(); renderSummary(); renderAllIssues(); });
  $("#iList").onchange = (e) => handleCardEvent(e, () => { renderStudentInspect(); renderSummary(); renderAllIssues(); });
}

// ---------------- 패널 4: 추출 데이터 (학생별) ----------------
function rankColor(r) {
  if (r == null) return "";
  const h = r <= 2 ? "var(--ok)" : r <= 4 ? "var(--c4)" : r <= 6 ? "var(--warn)" : "var(--bad)";
  return `style="color:${h};background:color-mix(in srgb, ${h} 12%, transparent)"`;
}

function weightedRank(rows) {
  let s = 0, c = 0;
  for (const g of rows) if (g.rank && g.credits) { s += g.rank * g.credits; c += g.credits; }
  return c ? s / c : null;
}

const EDIT_FMT = {
  md: { label: "Markdown", ext: "md", mime: "text/markdown", make: recordToMarkdown, parse: (t) => markdownToRecord(t, "md") },
  json: { label: "JSON", ext: "json", mime: "application/json", make: recordToJSON, parse: (t) => jsonToRecord(t, "json") },
};

function renderData() {
  const p = $("#panel-data"); if (!p) return;
  const st = currentStudent();
  if (!st) { p.innerHTML = ""; return; }
  const r = st.record;
  const avgRank = weightedRank(r.grades);
  const stats = [
    ["자율활동", r.creative.filter((c) => c.area === "자율활동" && c.text).length, "개 학년"],
    ["동아리활동", r.creative.filter((c) => c.area === "동아리활동" && c.text).length, "개 학년"],
    ["진로활동", r.creative.filter((c) => c.area === "진로활동" && c.text).length, "개 학년"],
    ["교과 성적", r.grades.length, `과목 · ${avgRank ? avgRank.toFixed(2) + "등급" : "-"}`],
    ["세특", r.seteuk.length, "개 과목"],
    ["행특", r.behavior.length, "개 학년"],
  ];
  const creativeHtml = r.creative.filter((c) => c.text || c.hope).map((c) => `
    <div class="entry"><div class="entry-h"><span class="badge accent">${c.grade}학년</span>${esc(c.area)}${c.hours != null ? `<span class="badge">${c.hours}시간</span>` : ""}${c.hope ? `<span class="badge ok">희망분야 · ${esc(c.hope)}</span>` : ""}</div>
    <p class="${c.text ? "" : "muted"}">${esc(c.text || "기록 없음")}</p></div>`).join("") || `<p class="hint">기록이 없습니다.</p>`;
  const gradeRows = r.grades.map((g) => `<tr>
    <td>${g.grade}-${g.semester ?? "?"}</td><td>${esc(g.kind)}</td><td>${esc(g.group)}</td><td><b>${esc(g.subject)}</b></td>
    <td class="num">${g.credits}</td><td class="num">${g.score != null ? `${g.score} / ${g.avg}${g.sd != null ? ` (${g.sd})` : ""}` : "-"}</td>
    <td>${g.achievement ?? "-"}${g.students ? ` <small>(${g.students})</small>` : ""}</td>
    <td>${g.rank ? `<span class="rank" ${rankColor(g.rank)}>${g.rank}</span>` : g.distribution ? `<small>${esc(g.distribution)}</small>` : "-"}</td></tr>`).join("");
  const seteukHtml = r.seteuk.map((s) => `<div class="entry"><div class="entry-h"><span class="badge accent">${s.grade}학년</span>${esc(s.subject)}${s.kind !== "일반" ? `<span class="badge">${esc(s.kind)}</span>` : ""}</div><p>${esc(s.text)}</p></div>`).join("");
  const behHtml = r.behavior.map((b) => `<div class="entry"><div class="entry-h"><span class="badge accent">${b.grade}학년</span>행동특성 및 종합의견</div><p>${esc(b.text)}</p></div>`).join("");
  const gradeEntries = (arr, label) => arr.map((b) => `<div class="entry"><div class="entry-h">${b.grade ? `<span class="badge accent">${b.grade}학년</span>` : ""}${label}</div><p>${esc(b.text)}</p></div>`).join("") || `<p class="hint">찾은 기록이 없습니다.</p>`;
  const acc = (title, n, body, open = false) => `<details class="acc" ${open ? "open" : ""}><summary>${title}<span class="badge">${n}</span><span class="chev">${icon("chev")}</span></summary><div class="acc-body">${body}</div></details>`;

  const structured = recordCount(r) > 0;
  const fromPdf = r.meta.source === "pdf";
  const fromNeis = String(r.meta.source || "").startsWith("neis-");
  const openSec = r.creative.some((c) => c.text) ? "creative"
    : r.seteuk.length ? "seteuk"
    : r.behavior.length ? "behavior"
    : (r.attendance || []).length ? "attendance"
    : (r.reading || []).length ? "reading"
    : "creative";
  const fmt = st.edit.fmt || "md";
  const draft = st.edit.draft ?? EDIT_FMT[fmt].make(r);

  p.innerHTML = `
    ${studentBarHtml(st, { withExport: false })}
    ${r.meta.warnings.length ? `<div class="warnbox">${icon("alert")}<span>${r.meta.warnings.map(esc).join("<br>")}${structured ? " 일부 영역은 아래 전송 텍스트에서 직접 보완할 수 있습니다." : ""}</span></div>` : ""}
    ${structured ? `
    <div class="stat-row">${stats.map(([k, v, u]) => `<div class="stat"><small>${k}</small><b>${v}<em>${u}</em></b></div>`).join("")}</div>
    <div class="card sec">
      <div class="sec-head"><h3>${esc(st.label)} · ${fromPdf ? "추출된" : "불러온"} 점검 영역</h3><span class="sub">${fromPdf ? "성명·학교·반·번호 등 개인정보는 읽지 않았습니다" : fromNeis ? "나이스 엑셀에서 성명·학생개인번호 등 개인정보 열을 제외하고 번호·기록만 불러왔습니다" : `${esc(SOURCE_LABEL[r.meta.source] || "")} 파일에서 불러왔습니다`}${r.meta.masked ? ` · 개인정보 의심 패턴 ${r.meta.masked}건 마스킹` : ""}</span></div>
      ${acc("창의적 체험활동 — 자율 · 동아리 · 진로", r.creative.filter((c) => c.text).length, creativeHtml, openSec === "creative")}
      ${acc("교과 성적 <small class='muted'>세특 누락 확인용 · AI 미전송</small>", r.grades.length, `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>학년-학기</th><th>구분</th><th>교과</th><th>과목</th><th>학점</th><th>원점수/평균(표준편차)</th><th>성취도(수강자)</th><th>등급/분포</th></tr></thead><tbody>${gradeRows}</tbody></table></div>`)}
      ${acc("세부능력 및 특기사항", r.seteuk.length, seteukHtml, openSec === "seteuk")}
      ${acc("행동특성 및 종합의견", r.behavior.length, behHtml, openSec === "behavior")}
      ${acc("출결상황 특기사항 <small class='muted'>점검 전용</small>", (r.attendance || []).length, gradeEntries(r.attendance || [], "출결 특기사항"), openSec === "attendance")}
      ${acc("독서활동상황 <small class='muted'>점검 전용</small>", (r.reading || []).length, gradeEntries(r.reading || [], "독서활동상황"), openSec === "reading")}
    </div>
    <div class="card sec edit-card">
      <div class="sec-head"><h3>파일로 저장 · 편집 (${esc(st.label)})</h3><span class="sub">추출 데이터를 MD·JSON으로 고치고 저장합니다. 저장한 파일은 다음에 다시 올릴 수 있습니다.</span></div>
      <div class="edit-bar">
        <div class="seg fmt-seg" id="editFmt">${Object.entries(EDIT_FMT).map(([k, v]) => `<button type="button" data-v="${k}" class="${k === fmt ? "on" : ""}">${v.label}</button>`).join("")}</div>
        <span class="edit-state" id="editState">${st.edit.draft != null ? "수정됨 · 아직 적용 안 함" : ""}</span>
        <span class="grow"></span>
        <button class="btn-ghost sm" id="editReset" type="button">${icon("refresh")}되돌리기</button>
        <button class="btn-primary sm" id="editApply" type="button">${icon("check")}편집 내용 적용</button>
      </div>
      <textarea class="input mono" id="editText" spellcheck="false" aria-label="${EDIT_FMT[fmt].label} 편집">${esc(draft)}</textarea>
      <div class="edit-bar">
        <button class="btn-ghost sm" id="editDl" type="button">${icon("download")}.${EDIT_FMT[fmt].ext}로 저장</button>
        <button class="btn-ghost sm" id="editDlOther" type="button">${icon("download")}.${fmt === "md" ? "json" : "md"}로 저장</button>
        <button class="btn-ghost sm" id="editXlsx" type="button">${icon("download")}엑셀(.xlsx)로 저장</button>
        <button class="btn-ghost sm" id="editCopy" type="button">${icon("copy")}복사</button>
      </div>
    </div>` : ""}
    <div class="card sec send-box">
      <div class="sec-head"><h3>AI 정밀 점검에 전송될 텍스트 (${esc(st.label)})</h3><span class="sub" id="sendLen">${st.inspectText.length.toLocaleString()}자</span>
        <div class="right"><button class="btn-ghost sm" id="restoreText" type="button">${icon("refresh")}원래대로</button></div></div>
      <p class="hint" style="text-align:left;margin:-6px 0 10px">점검에는 성적표 숫자와 파일명·번호를 빼고 서술형 영역과 출결 특기사항·독서만 보냅니다. 전송 전에 확인하고 빼고 싶은 내용은 직접 지우거나 고칠 수 있습니다.</p>
      <textarea class="input mono" id="sendText" spellcheck="false">${esc(st.inspectText)}</textarea>
    </div>`;

  bindStudentBar(p, st, "data");
  $("#sendText").oninput = (e) => { st.inspectText = e.target.value; $("#sendLen").textContent = `${st.inspectText.length.toLocaleString()}자`; };
  $("#restoreText").onclick = () => { st.inspectText = inspectText(st.record); $("#sendText").value = st.inspectText; $("#sendLen").textContent = `${st.inspectText.length.toLocaleString()}자`; toast("추출 원본으로 되돌렸습니다."); };

  if (structured) bindEditCard(st);
}

function bindEditCard(st) {
  const ta = $("#editText");
  const parseDraft = () => {
    const f = EDIT_FMT[st.edit.fmt];
    const r = f.parse(ta.value);
    if (!recordCount(r)) throw new Error(`${f.label} 내용에서 6개 영역을 찾지 못했습니다. 영역 제목(##, ###)이나 키 이름을 확인하세요.`);
    r.meta.source = st.record.meta.source;
    r.meta.pages = st.record.meta.pages;
    if (!r.attendance?.length) r.attendance = st.record.attendance || [];
    if (!r.reading?.length) r.reading = st.record.reading || [];
    return r;
  };
  const saveStudentDataFile = (content, ext, mime) => {
    const blob = content instanceof Blob ? content : new Blob([content], { type: `${mime};charset=utf-8` });
    saveBlob(blob, `생기부_${st.safeFileId}_추출데이터_${isoDate()}.${ext}`);
  };

  ta.oninput = () => { st.edit.draft = ta.value; $("#editState").textContent = "수정됨 · 아직 적용 안 함"; };
  $("#editFmt").onclick = (e) => {
    const b = e.target.closest("button"); if (!b || b.dataset.v === st.edit.fmt) return;
    if (st.edit.draft != null) {
      try { const r = parseDraft(); st.edit = { fmt: b.dataset.v, draft: EDIT_FMT[b.dataset.v].make(r) }; }
      catch (err) { return toast(err.message, true); }
    } else st.edit = { fmt: b.dataset.v, draft: null };
    renderData();
  };
  $("#editReset").onclick = () => {
    if (st.edit.draft == null) return;
    if (!confirm("적용하지 않은 편집 내용을 버릴까요?")) return;
    st.edit.draft = null; renderData();
  };
  $("#editApply").onclick = () => {
    try {
      const r = parseDraft();
      const fmt = st.edit.fmt;
      st.record = r;
      st.inspectText = inspectText(r);
      st.edit = { fmt, draft: null };
      runRuleCheck(st);
      runClassCrossChecks();
      renderAll();
      toast(`${st.label} 편집 내용을 적용하고 규칙 점검을 갱신했습니다.`);
    } catch (err) { toast(err.message, true); }
  };
  const current = () => { try { return st.edit.draft != null ? parseDraft() : st.record; } catch (err) { toast(err.message, true); return null; } };
  $("#editDl").onclick = () => { const f = EDIT_FMT[st.edit.fmt]; if (st.edit.fmt === "json" && st.edit.draft != null && !current()) return; saveStudentDataFile(ta.value, f.ext, f.mime); };
  $("#editDlOther").onclick = () => { const r = current(); if (!r) return; const f = EDIT_FMT[st.edit.fmt === "md" ? "json" : "md"]; saveStudentDataFile(f.make(r), f.ext, f.mime); };
  $("#editXlsx").onclick = async () => {
    const r = current(); if (!r) return;
    try {
      const XLSX = await loadXLSX();
      const out = XLSX.write(recordToWorkbook(XLSX, r), { bookType: "xlsx", type: "array" });
      saveStudentDataFile(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "xlsx");
    } catch (err) { toast(err.message, true); }
  };
  $("#editCopy").onclick = async () => { try { await navigator.clipboard.writeText(ta.value); toast("클립보드에 복사했습니다."); } catch { toast("복사에 실패했습니다.", true); } };
}

// ---------------- 엑셀 & 인쇄 내보내기 ----------------
function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

const sortItemsForExport = (items) => {
  const order = { 위반: 0, 주의: 1, 확인: 2 };
  const ai = (a) => { const i = INSPECT_AREAS.indexOf(a); return i < 0 ? 99 : i; };
  return [...items].sort((a, b) => order[a.level] - order[b.level] || ai(a.area) - ai(b.area) || a.grade - b.grade);
};

function uniqueSheetName(base, used) {
  const clean = String(base || "학생").replace(/[\\/*?:\[\]]/g, "_").slice(0, 28) || "학생";
  let name = clean;
  let k = 2;
  while (used.has(name)) {
    name = `${clean.slice(0, 24)}_${k++}`;
  }
  used.add(name);
  return name;
}

// 엑셀 셀 수식 오인(=, +, -, @ 시작 문자열) 방어
const safeCell = (v) => (typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : v);
const safeRows = (rows) => rows.map((row) => row.map(safeCell));

// 학급 통합 엑셀 (학급요약 + 전체점검결과 + 중복문구 + 자주쓴표현 + 학생별 시트)
async function exportBatchXlsx() {
  if (!S.students.length) return toast("내보낼 학생 데이터가 없습니다.", true);
  try {
    const XLSX = await loadXLSX();
    const wb = XLSX.utils.book_new();
    const usedNames = new Set(["학급요약", "전체점검결과", "중복문구", "자주쓴표현"]);
    const c = classCounts();

    // 1) 학급요약 시트
    const sumHead = ["학생번호", "구분·쪽수", "최대 바이트", "한도", "사용률", "위반", "주의", "확인", "합계", "처리 완료", "규칙 점검", "AI 점검", "AI 상태", "AI 점검 총평"];
    const sumRows = S.students.map((st) => {
      const sc = studentCounts(st);
      const bs = studentByteStats(st.record);
      const live = studentLiveItems(st);
      const aiState = st.inspect.state === "done" ? "완료" : st.inspect.state === "error" ? `실패(${st.inspect.error.slice(0, 30)})` : "미실행";
      return [
        st.label,
        st.record.meta.pages ? `PDF ${st.record.meta.pages}쪽` : SOURCE_LABEL[st.record.meta.source] || "",
        bs ? bs.maxBytes : "",
        bs ? bs.maxLimit : "",
        bs ? `${Math.round(bs.maxRatio * 100)}%` : "",
        sc.bad, sc.warn, sc.info, sc.total, sc.done,
        live.filter((x) => x.source === "규칙").length,
        live.filter((x) => x.source === "AI").length,
        aiState,
        st.inspect.overview || "",
      ];
    });
    const sumSheetData = [
      ["생기부 다중 점검 결과 (학급 요약)"],
      ["점검일", today(), "대상 학생 수", `${S.students.length}명`],
      ["기준", "2026학년도 학교생활기록부 기재요령(고등학교)·현장점검 도움자료·학교 표현 규정"],
      ...($("#inspectGuide").value.trim() ? [["추가 점검 지침", $("#inspectGuide").value.trim()]] : []),
      [],
      sumHead,
      ...sumRows,
      ["학급 합계", `${S.students.length}명`, "", "", "", c.bad, c.warn, c.info, c.total, c.done,
        allClassLiveItems().filter((x) => x.source === "규칙").length,
        allClassLiveItems().filter((x) => x.source === "AI").length,
        `AI 완료 ${c.aiDone}/${S.students.length}명`, ""],
      [],
      ["※ 자동 점검은 보조 도구입니다. 최종 판단과 수정은 NEIS 원본에서 담당 교사와 학교 학업성적관리위원회가 직접 확인하세요."],
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(safeRows(sumSheetData));
    wsSummary["!cols"] = [12, 12, 10, 8, 8, 8, 8, 8, 8, 10, 10, 10, 14, 60].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsSummary, "학급요약");

    // 2) 전체점검결과 시트
    const allHead = ["연번", "학생번호", "수준", "학년", "영역", "과목", "문제 유형", "문제 구절", "앞뒤 문맥", "문제 내용", "근거", "수정 방향", "점검 방식", "처리 여부"];
    const allRows = [];
    let seq = 1;
    for (const st of S.students) {
      const sorted = sortItemsForExport(studentLiveItems(st));
      for (const x of sorted) {
        allRows.push([seq++, st.label, x.level, x.grade || "", I_AREA_LABEL[x.area] || x.area, x.subject, x.category, x.quote, x.context || "", x.problem, x.basis, x.fix, x.source, x.done ? "완료" : ""]);
      }
    }
    const wsAll = XLSX.utils.aoa_to_sheet(safeRows([allHead, ...allRows]));
    wsAll["!cols"] = [6, 11, 6, 5, 8, 14, 18, 30, 44, 50, 30, 44, 8, 8].map((wch) => ({ wch }));
    wsAll["!autofilter"] = { ref: `A1:N${allRows.length + 1}` };
    XLSX.utils.book_append_sheet(wb, wsAll, "전체점검결과");

    // 3) 중복문구 시트 (학생 간 유사도 35% 이상)
    const dupHead = ["일치율", "영역", "학년", "과목", "학생 1", "학생 2"];
    const dupRows = S.classAnalysis.pairs.length
      ? S.classAnalysis.pairs.map((pr) => [`${Math.round(pr.sim * 100)}%`, I_AREA_LABEL[pr.area] || pr.area, pr.grade || "", pr.subject || "", pr.aLabel, pr.bLabel])
      : [["35% 이상 겹치는 기록 없음", "", "", "", "", ""]];
    const wsDup = XLSX.utils.aoa_to_sheet(safeRows([dupHead, ...dupRows]));
    wsDup["!cols"] = [10, 10, 6, 18, 14, 14].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsDup, "중복문구");

    // 4) 자주쓴표현 시트 (반복 상투어)
    const comHead = ["표현", "학생 수", "비율"];
    const comRows = S.classAnalysis.commonPhrases.length
      ? S.classAnalysis.commonPhrases.map((cp) => [cp.phrase, cp.count, `${Math.round(cp.ratio * 100)}%`])
      : [["20% 이상(최소 4명) 반복된 표현 없음", "", ""]];
    const wsCom = XLSX.utils.aoa_to_sheet(safeRows([comHead, ...comRows]));
    wsCom["!cols"] = [56, 10, 10].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsCom, "자주쓴표현");

    // 5) 학생별 시트
    const stuHead = ["번호", "수준", "학년", "영역", "과목", "문제 유형", "문제 구절", "앞뒤 문맥", "문제 내용", "근거", "수정 방향", "점검 방식", "처리 여부"];
    for (const st of S.students) {
      const sorted = sortItemsForExport(studentLiveItems(st));
      const rows = sorted.length
        ? sorted.map((x, i) => [i + 1, x.level, x.grade || "", I_AREA_LABEL[x.area] || x.area, x.subject, x.category, x.quote, x.context || "", x.problem, x.basis, x.fix, x.source, x.done ? "완료" : ""])
        : [["-", "", "", "", "", "지적 사항 없음", "", "", "점검 결과 발견된 항목이 없습니다.", "", "", "", ""]];
      const top = [
        [`생기부 점검 결과 — ${st.label}`],
        ["점검일", today(), "AI 총평", st.inspect.overview || "(AI 미실행)"],
        [],
        stuHead,
        ...rows,
      ];
      const wsStu = XLSX.utils.aoa_to_sheet(safeRows(top));
      wsStu["!cols"] = [6, 6, 5, 8, 14, 18, 30, 44, 50, 30, 44, 8, 8].map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, wsStu, uniqueSheetName(st.label, usedNames));
    }

    const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    saveBlob(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `생기부_다중점검_${isoDate()}.xlsx`);
    toast(`통합 엑셀 파일(학급요약·전체결과·중복문구·자주쓴표현·학생별 ${S.students.length}시트)을 저장했습니다.`);
  } catch (e) { toast(e.message, true); }
}

// 개별 학생 엑셀 (점검결과 · 요약 시트)
async function exportStudentXlsx(st) {
  const items = studentLiveItems(st);
  if (!items.length) return toast(`${st.label}에 내보낼 점검 결과가 없습니다.`, true);
  try {
    const XLSX = await loadXLSX();
    const sorted = sortItemsForExport(items);
    const head = ["번호", "수준", "학년", "영역", "과목", "문제 유형", "문제 구절", "앞뒤 문맥", "문제 내용", "근거", "수정 방향", "점검 방식", "처리 여부"];
    const rows = sorted.map((x, i) => [i + 1, x.level, x.grade || "", I_AREA_LABEL[x.area] || x.area, x.subject, x.category, x.quote, x.context || "", x.problem, x.basis, x.fix, x.source, x.done ? "완료" : ""]);
    const ws = XLSX.utils.aoa_to_sheet(safeRows([head, ...rows]));
    ws["!cols"] = [6, 6, 5, 8, 14, 18, 30, 44, 50, 30, 44, 8, 8].map((wch) => ({ wch }));
    ws["!autofilter"] = { ref: `A1:M${rows.length + 1}` };
    const cnt = (lv) => items.filter((x) => x.level === lv).length;
    const sum = [
      [`생기부 점검 결과 (${st.label})`], ["점검일", today()],
      ["기준", "2026학년도 학교생활기록부 기재요령(고등학교)·현장점검 도움자료·학교 표현 규정"],
      [], ["수준", "건수"], ["위반", cnt("위반")], ["주의", cnt("주의")], ["확인", cnt("확인")], ["합계", items.length],
      ["처리 완료", items.filter((x) => x.done).length], [],
      ["규칙 점검", items.filter((x) => x.source === "규칙").length], ["AI 정밀 점검", items.filter((x) => x.source === "AI").length],
      ...(st.inspect.overview ? [[], ["AI 점검 총평", st.inspect.overview]] : []),
      ...($("#inspectGuide").value.trim() ? [[], ["추가 점검 지침", $("#inspectGuide").value.trim()]] : []),
      [], ["※ 자동 점검은 보조 도구입니다. 최종 판단과 수정은 NEIS 원본에서 담당 교사가 직접 확인하세요."],
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(safeRows(sum));
    ws2["!cols"] = [{ wch: 16 }, { wch: 90 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "점검결과");
    XLSX.utils.book_append_sheet(wb, ws2, "요약");
    const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    saveBlob(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `생기부점검_${st.safeFileId}_${isoDate()}.xlsx`);
    toast(`${st.label} 엑셀 파일을 저장했습니다.`);
  } catch (e) { toast(e.message, true); }
}

function studentPrintSection(st) {
  const items = sortItemsForExport(studentLiveItems(st));
  const sc = studentCounts(st);
  return `<section class="p-stu">
    <h2>${esc(st.label)} — 위반 ${sc.bad} · 주의 ${sc.warn} · 확인 ${sc.info} (처리 ${sc.done}/${sc.total})</h2>
    ${st.inspect.overview ? `<p style="margin:4pt 0 8pt;color:#333"><b>AI 총평:</b> ${esc(st.inspect.overview)}</p>` : ""}
    ${items.length ? items.map((x) => `<div class="p-item ${LEVEL_CLS[x.level]}">
      <div class="p-head">[${esc(x.level)}] ${esc(x.category)} · ${esc(where(x))} (${esc(x.source)})${x.done ? " · [처리 완료]" : ""}</div>
      <div class="p-quote">${esc(x.context || x.quote)}</div>
      <div>${esc(x.problem)}</div>
      <div class="p-fix"><b>수정 방향:</b> ${esc(x.fix)} <span style="color:#666">(${esc(x.basis)})</span></div>
    </div>`).join("") : `<p style="color:#555">발견된 지적 사항이 없습니다.</p>`}
  </section>`;
}

function printBatchReport() {
  if (!S.students.length) return toast("인쇄할 점검 결과가 없습니다.", true);
  const c = classCounts();
  const tableRows = S.students.map((st) => {
    const sc = studentCounts(st);
    return `<tr><td><b>${esc(st.label)}</b></td><td>${sc.bad}</td><td>${sc.warn}</td><td>${sc.info}</td><td>${sc.total}</td><td>${sc.done}/${sc.total}</td><td>${st.inspect.state === "done" ? "완료" : "미실행"}</td><td>${esc(st.inspect.overview || "")}</td></tr>`;
  }).join("");
  $("#printRoot").innerHTML = `
    <h1>생기부 다중 점검 결과 리포트</h1>
    <div class="meta">점검일 ${esc(today())} · 대상 ${S.students.length}명 · 위반 ${c.bad}건 · 주의 ${c.warn}건 · 확인 ${c.info}건 · 기준: 2026학년도 기재요령(고등학교)</div>
    <table>
      <thead><tr><th>번호</th><th>위반</th><th>주의</th><th>확인</th><th>합계</th><th>처리</th><th>AI</th><th>AI 총평</th></tr></thead>
      <tbody>${tableRows}</tbody>
    </table>
    ${S.students.map(studentPrintSection).join("")}
    <p class="p-note">※ 자동 점검은 보조 도구입니다. 최종 판단과 수정은 NEIS 원본에서 담당 교사가 직접 확인하세요.</p>`;
  window.print();
}

function printStudentReport(st) {
  if (!st) return;
  $("#printRoot").innerHTML = `
    <h1>생기부 점검 결과 (${esc(st.label)})</h1>
    <div class="meta">점검일 ${esc(today())} · 기준: 2026학년도 기재요령(고등학교)·현장점검 도움자료·학교 표현 규정</div>
    ${studentPrintSection(st)}
    <p class="p-note">※ 자동 점검은 보조 도구입니다. 최종 판단과 수정은 NEIS 원본에서 담당 교사가 직접 확인하세요.</p>`;
  window.print();
}

// ---------------- 초기화 ----------------
async function init() {
  hydrateIcons();
  initTheme();
  initUpload();
  initSide();
  $(".tabs").onclick = (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    setTab(b.dataset.tab);
    if (b.dataset.tab === "summary") renderSummary();
    if (b.dataset.tab === "all") renderAllIssues();
    if (b.dataset.tab === "student") renderStudentInspect();
    if (b.dataset.tab === "data") renderData();
  };
  $("#privacyBtn").onclick = () => $("#privacyDlg").showModal();
  window.addEventListener("beforeunload", (e) => {
    if (S.batch.running || S.students.some((st) => st.inspect.ai.length || studentItems(st).some((x) => x.done))) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  initKeyDialog();
  try {
    const h = await fetch("/api/health").then((r) => r.json());
    server.key = !!h.keyConfigured;
    if (h.model) server.model = h.model;
    if (h.defaultFlash) server.defaultFlash = h.defaultFlash;
    if (Array.isArray(h.models) && h.models.length) server.models = h.models;
    fillModels([], { selected: getModel() });
  } catch {}
  silentKeyCheck();
}
init();
