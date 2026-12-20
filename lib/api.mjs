// 생기부 다중 점검 Lab — AI API 처리 (로컬 server.mjs와 Vercel api/[route].js가 공용으로 사용)
// - PDF 원본과 파일명은 서버로 오지 않는다. 브라우저에서 추출·마스킹된 점검용 텍스트만 받는다.
// - 요청 본문과 API 키는 저장·로그하지 않는다. 키는 해당 요청에만 쓴다.
// - AI 서비스는 Google Gemini(@google/genai SDK) 하나만 쓴다. 모델은 설정 창에서 고른다(x-ai-model 헤더).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ApiError } from "@google/genai";
import { scrub } from "../public/parser.js";
import { INSPECT_SYSTEM, INSPECT_RULES } from "./inspect-guide.mjs";
import {
  AUTO_FLASH,
  DEFAULT_MODEL,
  CURRENT_FLASH_MODEL,
  FALLBACK_MODELS,
  normalizeModelId,
  isAutoFlash,
  fetchGeminiModels,
  getCachedModels,
  buildCandidateOrder,
} from "./models.mjs";

export { AUTO_FLASH, DEFAULT_MODEL };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
try { process.loadEnvFile(path.join(root, ".env")); } catch { /* .env 없음 (Vercel은 환경 변수 사용) */ }

// 서버 환경 변수로 기본 모델을 고정하지 않으면 실시간 조회 최신 Flash(현재 gemini-helium)를 사용한다
const ENV_MODEL = normalizeModelId(process.env.GEMINI_MODEL);
const MODELS = [...new Set([ENV_MODEL, ...FALLBACK_MODELS].filter(Boolean))];
export const MODEL = ENV_MODEL || CURRENT_FLASH_MODEL;
const API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";

// 키 우선순위: 브라우저 설정 창에서 입력한 키(x-gemini-key 헤더) → 서버 .env 키
const clients = new Map();
function clientFor(key) {
  if (!key) return null;
  if (!clients.has(key)) {
    if (clients.size > 20) clients.clear();
    clients.set(key, new GoogleGenAI({ apiKey: key }));
  }
  return clients.get(key);
}
const cleanKey = (v) => { const k = String(v || "").trim(); return /^[\w.\-]{20,200}$/.test(k) ? k : ""; };
function keyFrom(req) {
  return cleanKey(req.headers["x-gemini-key"]) || API_KEY;
}

// ---------------- 생기부 점검 ----------------
const INSPECT_AREA_ENUM = ["출결상황", "자율활동", "동아리활동", "진로활동", "세부능력및특기사항", "독서활동상황", "행동특성및종합의견", "기타"];
const inspectSchema = {
  type: "object",
  properties: {
    overview: { type: "string", description: "점검 총평 2~3문장 (가장 시급하게 고칠 점 중심)" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["위반", "주의", "확인"] },
          category: { type: "string", description: "문제 유형 (예: 특정 기관명, 단순 나열, 오타·맞춤법, 띄어쓰기, 어법 오류, 비문, 영역 간 중복, 추측·감상 종결, 영역 부적합)" },
          area: { type: "string", enum: INSPECT_AREA_ENUM },
          grade: { type: "integer", minimum: 0, maximum: 3, description: "학년 (모르면 0)" },
          subject: { type: "string", description: "세특이면 과목명, 아니면 빈 문자열" },
          quote: { type: "string", description: "문제가 되는 원문 구절을 글자 그대로 발췌 (60자 이내)" },
          problem: { type: "string", description: "무엇이 왜 문제인지 1~2문장" },
          basis: { type: "string", description: "근거 규정 (예: 기재요령 p.18 유의사항, 현장점검 11-②, 학교 표현 규정, 맞춤법)" },
          fix: { type: "string", description: "짧은 수정 방향 또는 용어·오탈자 교정. 완성 문장 대필 금지" },
        },
        required: ["level", "category", "area", "grade", "subject", "quote", "problem", "basis", "fix"],
      },
    },
  },
  required: ["overview", "items"],
};

function inspectPrompt(b) {
  const custom = String(b.instructions || "").trim().slice(0, 4000);
  const known = Array.isArray(b.ruleHits) ? b.ruleHits.slice(0, 120).map((s) => "- " + String(s).slice(0, 80)).join("\n") : "";
  return `${INSPECT_RULES}
${custom ? `
[선생님이 특별히 요청한 점검 지침 — 위 기준과 함께 반드시 적용]
${custom}
` : ""}
다음 학교생활기록부 기록을 위 기준으로 점검해 문제 구절을 찾아내세요.

점검 방법
1. 각 영역의 모든 문장을 빠짐없이 읽고, 기재 불가 사항·기재 금지 행위·처리 요령·영역별 기준·학교 표현 규정 위반과 오타·맞춤법·어법·문장 오류를 찾습니다.
2. 금지어처럼 글자만 보고 잡히는 문제는 앱이 이미 따로 검사했습니다(아래 '이미 찾은 항목'). 그것은 다시 적지 말고, 문맥을 읽어야 알 수 있는 문제에 집중하세요.
   예: 대회·수상을 돌려 말한 표현, 교외·해외 활동 암시, 학생이 작성한 듯한 1인칭 서술, 과장·부풀림, 활동 단순 나열, 성취기준 지식의 단순 서술, 창체 체험을 세특에 기재, 다른 영역에 들어가야 할 내용, 관찰 근거 없는 평가, 오타·맞춤법·어법·비문
3. 오타·띄어쓰기·맞춤법·어법·비문은 앱 규칙이 흔한 몇 가지만 잡습니다. 기준 F에 따라 모든 문장을 한 번 더 따로 훑어, 이미 찾은 항목에 없는 오류는 하나도 빠뜨리지 말고 각각 적습니다.
4. 같은 문제가 같은 문장에서 반복되면 한 번만 적습니다. 문제가 없는 영역은 적지 않습니다.
5. area·grade·subject는 기록의 [ ] 머리표를 보고 정확히 적습니다.
${known ? `
[이미 찾은 항목 — 다시 적지 말 것]
${known}
` : ""}
[학교생활기록부 — 점검 대상]
${b.record}`;
}

async function streamInspect(b, res, ai) {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const send = (o) => res.write(JSON.stringify(o) + "\n");
  try {
    let text = "";
    let last = 0;
    for await (const piece of ai.stream(inspectPrompt(b), inspectSchema, INSPECT_SYSTEM)) {
      text += piece;
      const n = (text.match(/"fix"\s*:/g) || []).length;
      if (n !== last) { last = n; send({ type: "progress", count: n }); }
    }
    const data = parseJSON(text);
    send({ type: "done", overview: data.overview || "", items: data.items || [] });
  } catch (e) {
    send({ type: "error", message: errorMessage(e), code: e?.status || 0 });
  }
  res.end();
}

// ---------------- Gemini 호출 ----------------
function genConfig(schema, system = INSPECT_SYSTEM) {
  return {
    systemInstruction: system,
    responseMimeType: "application/json",
    responseJsonSchema: schema,
    maxOutputTokens: 65536,
  };
}

// 키(클라이언트)별로 마지막에 성공한 자동 선택 모델을 기억해 같은 캐시 주기 안에서는 바로 시도한다
const goodModel = new WeakMap();
// 403 'project has been denied access'는 무료 등급에서 일부(주로 최신) 모델에만 걸리는 경우가 있어 다른 모델로 재시도한다
const projectDenied = (e) => e.status === 403 && /denied access/i.test(String(e.message || ""));
const retryable = (e) => e instanceof ApiError && (e.status >= 500 || e.status === 429 || e.status === 404 || projectDenied(e));
// pref: 'auto-flash'(최신 Flash 자동 선택) 또는 사용자가 선택·직접 입력한 모델 ID
async function withModel(ai, fn, pref, opts = {}) {
  const auto = isAutoFlash(pref);
  let discovered = getCachedModels(ai);
  if (auto && !discovered) {
    try { discovered = await fetchGeminiModels(ai); } catch { /* 목록 조회 실패 시 예비 후보로 진행 */ }
  }
  const saved = goodModel.get(ai);
  const epoch = discovered?.fetchedAt || 0;
  const good = auto && saved && saved.epoch === epoch ? saved.model : "";
  const order = buildCandidateOrder({
    pref,
    envModel: ENV_MODEL,
    flashModels: discovered?.flashModels || [],
    good,
    fallback: FALLBACK_MODELS,
  });
  let last;
  for (const model of order) {
    try {
      const r = await fn(model);
      if (auto) goodModel.set(ai, { model, epoch });
      return r;
    } catch (e) {
      last = e;
      if (opts.onRetry) opts.onRetry(model, e);
      if (!retryable(e)) throw e;
    }
  }
  if (last && typeof last === "object") last.triedModels = order;
  throw last;
}

function parseJSON(text) {
  const t = (text || "").trim();
  try { return JSON.parse(t); } catch { /* 코드펜스 등 제거 후 재시도 */ }
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/) || t.match(/(\{[\s\S]*\})/);
  if (m) return JSON.parse(m[1]);
  throw new Error("AI 응답을 해석하지 못했습니다.");
}

// ---------------- Gemini 호출 묶음 ----------------
function geminiProvider(ai, pref) {
  return {
    async *stream(prompt, schema, system) {
      const s = await withModel(ai, (m) => ai.models.generateContentStream({ model: m, contents: prompt, config: genConfig(schema, system) }), pref);
      for await (const chunk of s) yield chunk.text || "";
    },
    async test() {
      const requested = isAutoFlash(pref) ? AUTO_FLASH : normalizeModelId(pref);
      let used = "";
      let firstErr = null;
      const res = await withModel(ai, (m) => {
        used = m;
        return ai.models.generateContent({ model: m, contents: "연결 테스트입니다. 'OK'라고만 답하세요.", config: { maxOutputTokens: 256 } });
      }, pref, { onRetry: (m, e) => { if (!firstErr) firstErr = { model: m, status: e?.status || 0 }; } });
      const fellBack = !isAutoFlash(requested) && used !== requested;
      return {
        model: used,
        modelVersion: res.modelVersion || used,
        requestedModel: requested,
        auto: isAutoFlash(requested),
        fellBack,
        fallbackStatus: fellBack ? (firstErr?.status || 0) : 0,
        reply: (res.text || "").trim().slice(0, 40),
      };
    },
  };
}

// 요청 헤더(또는 연결 테스트 본문)에서 키·모델을 골라 provider를 만든다. 키가 없으면 null
function providerFrom(req, o = {}) {
  const model = normalizeModelId(o.model ?? req.headers["x-ai-model"]) || DEFAULT_MODEL;
  const ai = clientFor(cleanKey(o.key) || keyFrom(req));
  return ai ? geminiProvider(ai, model) : null;
}

// ---------------- 라우트 ----------------
const routes = {
  "GET /api/health": async () => ({
    ok: true,
    model: DEFAULT_MODEL,
    defaultFlash: MODEL,
    models: MODELS,
    keyConfigured: !!API_KEY,
  }),

  // 연결 테스트: 실시간 모델 목록 조회 + 짧은 생성 요청으로 키·모델·할당량을 한 번에 확인
  "POST /api/test-key": async (b, ai, req) => {
    const key = String(b.key || "").trim();
    const client = clientFor(cleanKey(key) || keyFrom(req));
    if (!client) throw httpError(400, "테스트할 API 키가 없습니다.");
    const model = normalizeModelId(b.model ?? req.headers["x-ai-model"]) || DEFAULT_MODEL;
    const t0 = Date.now();
    let listed = null;
    try { listed = await fetchGeminiModels(client, { force: true }); } catch { /* 목록 조회 실패가 테스트를 막지는 않음 */ }
    const p = geminiProvider(client, model);
    const r = await p.test();
    const fromServer = !cleanKey(key) && !cleanKey(req.headers["x-gemini-key"]);
    return {
      ok: true,
      ...r,
      models: listed?.models || [],
      latestFlash: listed?.latestFlash || (r.auto ? r.model : MODEL),
      ms: Date.now() - t0,
      source: fromServer ? "server" : "browser",
    };
  },

  // 이 키로 쓸 수 있는 Gemini 텍스트 생성 모델 목록 실시간 조회
  "POST /api/gemini-models": async (b, ai, req) => {
    const client = clientFor(cleanKey(b.key) || keyFrom(req));
    if (!client) throw httpError(400, "Gemini API 키가 없습니다.");
    const listed = await fetchGeminiModels(client, { force: true });
    return { models: listed.models, flashModels: listed.flashModels, latestFlash: listed.latestFlash };
  },
};

// 429 원문에서 어떤 한도(분당·하루)에 걸렸는지 찾아 알기 쉽게 알린다
function quotaMessage(m) {
  const ids = [...m.matchAll(/"quotaId"\s*:\s*"([^"]+)"|quota_id[^A-Za-z]+([A-Za-z-]+)|metric:\s*([\w./-]+)/g)].map((x) => x[1] || x[2] || x[3]).join(" ");
  const model = m.match(/model:\s*([\w.-]+)/)?.[1] || m.match(/"model"\s*:\s*"([^"]+)"/)?.[1] || "";
  const wait = m.match(/retry in ([\d.]+)s/i)?.[1] || m.match(/"retryDelay"\s*:\s*"(\d+)s"/)?.[1];
  const sec = wait ? Math.ceil(Number(wait)) : 0;
  const onModel = model ? ` (모델: ${model})` : "";
  if (/limit:\s*0\b/.test(m)) return `이 키의 무료 등급에는 이 모델을 쓸 할당량이 없습니다(limit 0)${onModel}. ‘API 설정’에서 다른 모델을 골라 보세요.`;
  if (/PerDay/i.test(ids)) return `오늘 쓸 수 있는 무료 요청 수를 다 썼습니다${onModel}. 한국 시간 오후 4~5시(태평양 시간 자정)에 초기화됩니다. ‘API 설정’에서 다른 모델을 고르면 바로 쓸 수 있을 수 있습니다.`;
  if (/PerMinute/i.test(ids)) return `1분에 보낼 수 있는 무료 요청 수를 넘었습니다${onModel}. ${sec ? `${sec}초` : "1분쯤"} 뒤 다시 시도하세요.`;
  if (/token/i.test(ids)) return `1분에 처리할 수 있는 무료 글자(토큰) 양을 넘었습니다${onModel}. ${sec ? `${sec}초` : "1분쯤"} 뒤 다시 시도하세요.`;
  return `요청 한도를 초과했습니다${onModel}. ${sec ? `${sec}초` : "1분쯤"} 뒤 다시 시도하고, 계속되면 하루 한도일 수 있으니 ‘API 설정’에서 다른 모델을 골라 보세요.`;
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function errorMessage(e) {
  if (e instanceof ApiError) {
    const m = String(e.message || "");
    const raw = m.match(/"message"\s*:\s*"([^"]{1,200})/)?.[1] || m.slice(0, 200);
    const tail = e.status === 429 ? "" : ` [${e.status}: ${raw}]`;
    const tried = (e.triedModels || MODELS).slice(0, 6).join(", ");
    if (e.status === 429) return quotaMessage(m) + tail;
    if (e.status >= 500) return `Gemini 서버 오류로 모든 후보 모델(${tried})이 실패했습니다.` + tail;
    if (e.status === 404) return `사용 가능한 모델을 찾지 못했습니다(${tried}). ‘API 설정’에서 다른 모델을 고르거나 모델 ID를 직접 입력해 보세요.` + tail;
    if (/API_KEY_INVALID|API key not valid|ACCESS_TOKEN_TYPE_UNSUPPORTED|API key expired/i.test(m)) return "API 키가 올바르지 않습니다. 키를 다시 복사해 붙여넣었는지 확인하세요." + tail;
    if (/location|region/i.test(m)) return "현재 지역에서 이 모델을 사용할 수 없습니다." + tail;
    if (/billing|FAILED_PRECONDITION/i.test(m)) return "이 키의 프로젝트에서 Gemini API를 쓸 수 없습니다. AI Studio에서 결제 또는 프로젝트 설정을 확인하세요." + tail;
    if (projectDenied(e)) return `Google이 이 키의 프로젝트 접근을 차단했습니다(키 형식 문제가 아님). 모든 후보 모델(${tried})에서 거부되었습니다. 학교(교육용) 계정의 키라면 학교 계정이 아닌 개인 Google 계정으로 새 키를 만들어 시도해 보세요. 그래도 막히면 결제를 연결해 보세요.` + tail;
    if (e.status === 401 || e.status === 403) return "Gemini API 키가 올바르지 않거나 권한이 없습니다. 학교(교육용) 계정의 키라면 개인 Google 계정으로 새 키를 만들어 시도해 보세요." + tail;
    if (e.status === 400) return "요청이 거부되었습니다 (400). 모델 이름이나 입력을 확인하세요." + tail;
  }
  return e.message || "알 수 없는 오류";
}

// ---------------- 요청 처리 ----------------
function readBody(req) {
  const clean = (body) => {
    // 2차 방어: 서버에서도 개인정보 패턴 마스킹
    if (body && typeof body.record === "string") body.record = scrub(body.record).slice(0, 120_000);
    return body || {};
  };
  // Vercel 런타임은 JSON 본문을 req.body로 미리 파싱해 준다
  if (req.body !== undefined) {
    try { return Promise.resolve(clean(typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body)); }
    catch { return Promise.reject(httpError(400, "잘못된 JSON")); }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 2_000_000) { reject(httpError(413, "요청이 너무 큽니다.")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(clean(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"))); }
      catch { reject(httpError(400, "잘못된 JSON")); }
    });
    req.on("error", reject);
  });
}

export const hasServerKey = !!API_KEY;

export async function handleApi(req, res) {
  const url = new URL(req.url, "http://localhost");
  const key = `${req.method} ${url.pathname}`;
  const json = (status, obj) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(obj));
  };
  try {
    const ai = providerFrom(req);
    const keyless = key === "GET /api/health" || key === "POST /api/test-key" || key === "POST /api/gemini-models";
    if (!keyless && !ai) return json(401, { error: "Gemini API 키가 없습니다. 오른쪽 위 ‘API 설정’에서 키를 등록하세요.", needKey: true });
    if (key === "POST /api/inspect") {
      const body = await readBody(req);
      if (!body.record) return json(400, { error: "점검할 생기부 데이터가 없습니다." });
      return await streamInspect(body, res, ai);
    }
    const handler = routes[key];
    if (!handler) return json(404, { error: "not found" });
    const body = req.method === "POST" ? await readBody(req) : {};
    return json(200, await handler(body, ai, req));
  } catch (e) {
    if (!res.headersSent) json(e.status || 500, { error: errorMessage(e) });
    else res.end();
  }
}
