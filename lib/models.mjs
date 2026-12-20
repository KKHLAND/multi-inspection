// Google Gemini 모델 실시간 조회·정렬 및 'auto-flash' 별칭 해석
// - 설정 창을 열거나 API 키 연결 테스트를 할 때 models.list API로 사용 가능한 최신 모델을 실시간 조회한다.
// - 클라이언트는 기본값으로 특정 모델명 대신 'auto-flash' 별칭을 저장하고, 실제 호출 시 현재 최신 Flash 모델로 자동 연결한다.

export const AUTO_FLASH = "auto-flash";
export const CURRENT_FLASH_MODEL = "gemini-helium";
export const DEFAULT_MODEL = CURRENT_FLASH_MODEL;

// 실시간 모델 목록 조회 전·실패 시 사용할 예비 후보 (최신 Flash 우선)
export const FALLBACK_MODELS = [
  CURRENT_FLASH_MODEL,
  "gemini-flash-latest",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

// 텍스트 생성(generateContent)에 부적합한 특수 목적 모델 제외
const EXCLUDE_RE = /embedding|tts|image|audio|live|native|computer-use|robotics|veo|imagen|aqa|bisection/i;

export function normalizeModelId(v) {
  const m = String(v || "").trim().replace(/^models\//i, "");
  return /^[\w.\-:/@]{1,100}$/.test(m) ? m : "";
}

export function isAutoFlash(model) {
  return String(model || "").trim().toLowerCase() === AUTO_FLASH;
}

export function isTextGeminiModel(m) {
  const id = typeof m === "string" ? normalizeModelId(m) : normalizeModelId(m?.id || m?.name);
  if (!id || !/^gemini-/i.test(id) || EXCLUDE_RE.test(id)) return false;
  if (typeof m === "object" && m && Array.isArray(m.supportedActions)) {
    return m.supportedActions.includes("generateContent");
  }
  return true;
}

function toMeta(m) {
  if (typeof m === "string") {
    return { id: normalizeModelId(m), displayName: "", description: "", version: "" };
  }
  return {
    id: normalizeModelId(m?.id || m?.name),
    displayName: String(m?.displayName || ""),
    description: String(m?.description || ""),
    version: String(m?.version || ""),
  };
}

export function isFlashModel(m) {
  const { id, displayName, description } = toMeta(m);
  if (!id) return false;
  const low = id.toLowerCase();
  if (/flash/i.test(low)) return true;
  if (/\b(pro|ultra)\b/i.test(low)) return false;
  if (low === "gemini-helium" || low.startsWith("gemini-helium-")) return true;
  if (low === "gemini-4-hydrogen" || low.startsWith("gemini-4-hydrogen-")) return true;
  return /\bflash\b/i.test(`${displayName} ${description}`);
}

function modelVersionScore(meta) {
  const low = meta.id.toLowerCase();
  const num = low.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1];
  if (num) return Number(num);
  // gemini-helium은 4.1로 평가해 4-hydrogen(4.0)·3.8-flash보다 우선하며, 향후 4.5/5.x 출시 시 자동으로 밀린다
  if (low === "gemini-helium" || low.startsWith("gemini-helium-")) return 4.1;
  const dispNum = meta.displayName.match(/gemini\s+(\d+(?:\.\d+)?)/i)?.[1];
  if (dispNum) return Number(dispNum);
  if (low === "gemini-flash-latest") return 2.95;
  if (low === "gemini-pro-latest") return 2.9;
  if (low === "gemini-flash-lite-latest") return 2.85;
  // 숫자 없는 신규 Flash 코드명(향후 출시)은 gemini-helium(4.1)보다 우선 평가
  if (isFlashModel(meta) && !/latest|exp|legacy/i.test(low)) return 4.2;
  return 0;
}

function modelTierScore(meta) {
  const low = meta.id.toLowerCase();
  const isLite = /lite/i.test(low);
  const isExp = /(?:^|-)exp(?:$|-)|thinking-exp/i.test(low);
  const isPreview = /preview/i.test(low);
  const isPinned = /(?:-\d{3}|-\d{2}-\d{2}|-\d{4})$/.test(low);
  if (isExp) return 1;
  if (isLite) return isPinned || isPreview ? 1.5 : 2;
  if (isPinned) return 3;
  if (isPreview) return 3.5;
  return 4;
}

export function compareModels(a, b) {
  const ma = toMeta(a);
  const mb = toMeta(b);
  const verDiff = modelVersionScore(mb) - modelVersionScore(ma);
  if (verDiff !== 0) return verDiff;
  const tierDiff = modelTierScore(mb) - modelTierScore(ma);
  if (tierDiff !== 0) return tierDiff;
  const flashDiff = Number(isFlashModel(mb)) - Number(isFlashModel(ma));
  if (flashDiff !== 0) return flashDiff;
  return ma.id.localeCompare(mb.id);
}

export function sortGeminiModels(rawList) {
  const map = new Map();
  for (const item of rawList || []) {
    if (!isTextGeminiModel(item)) continue;
    const meta = toMeta(item);
    if (meta.id && !map.has(meta.id)) map.set(meta.id, meta);
  }
  return [...map.values()].sort(compareModels);
}

export function pickFlashModels(rawList) {
  return sortGeminiModels(rawList).filter((m) => isFlashModel(m)).map((m) => m.id);
}

export function pickLatestFlash(rawList, fallback = CURRENT_FLASH_MODEL) {
  return pickFlashModels(rawList)[0] || fallback;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const modelCache = new WeakMap();
const inflightFetch = new WeakMap();

export async function fetchGeminiModels(client, { force = false } = {}) {
  if (!client) return { models: [], flashModels: [], latestFlash: CURRENT_FLASH_MODEL, fetchedAt: 0 };
  const cached = modelCache.get(client);
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
  if (!force && inflightFetch.has(client)) return inflightFetch.get(client);

  const job = (async () => {
    const pager = await client.models.list({ config: { pageSize: 100 } });
    const raw = [];
    for await (const m of pager) raw.push(m);
    const sorted = sortGeminiModels(raw);
    const models = sorted.map((m) => m.id);
    const flashModels = sorted.filter((m) => isFlashModel(m)).map((m) => m.id);
    const latestFlash = flashModels[0] || CURRENT_FLASH_MODEL;
    const entry = { models, flashModels, latestFlash, fetchedAt: Date.now() };
    modelCache.set(client, entry);
    return entry;
  })();

  inflightFetch.set(client, job);
  try {
    return await job;
  } finally {
    if (inflightFetch.get(client) === job) inflightFetch.delete(client);
  }
}

export function getCachedModels(client) {
  return modelCache.get(client) || null;
}

export function buildCandidateOrder({ pref, envModel, flashModels = [], good, fallback = FALLBACK_MODELS }) {
  const auto = isAutoFlash(pref);
  const env = normalizeModelId(envModel);
  const cleanPref = auto ? "" : (normalizeModelId(pref) || DEFAULT_MODEL);
  const list = auto
    ? [env, good, ...flashModels, ...fallback]
    : [cleanPref, env, ...flashModels, ...fallback];
  return [...new Set(list.filter(Boolean))];
}
