import assert from "node:assert/strict";
import {
  AUTO_FLASH,
  DEFAULT_MODEL,
  CURRENT_FLASH_MODEL,
  FALLBACK_MODELS,
  normalizeModelId,
  isAutoFlash,
  isFlashModel,
  sortGeminiModels,
  pickFlashModels,
  pickLatestFlash,
  fetchGeminiModels,
  buildCandidateOrder,
} from "../lib/models.mjs";

// 1. 기본 모델은 gemini-helium이고, auto-flash 별칭도 함께 지원
assert.equal(DEFAULT_MODEL, "gemini-helium");
assert.equal(CURRENT_FLASH_MODEL, "gemini-helium");
assert.equal(isAutoFlash("auto-flash"), true);
assert.equal(isAutoFlash(""), false);
assert.equal(isAutoFlash("gemini-helium"), false);
assert.equal(buildCandidateOrder({ pref: "", flashModels: ["gemini-5-flash"], fallback: FALLBACK_MODELS })[0], "gemini-helium");

// 2. 모델 ID 정규화 (models/ 접두사 정리 및 공백/잘못된 문자 거부)
assert.equal(normalizeModelId("  models/gemini-helium  "), "gemini-helium");
assert.equal(normalizeModelId("gemini-5-flash-preview"), "gemini-5-flash-preview");
assert.equal(normalizeModelId("bad model id"), "");

// 3. 현재 세대 목록에서 gemini-helium을 최신 Flash로 자동 선택하고 비텍스트·Pro 모델 구분
const currentList = [
  { name: "models/gemini-2.5-pro", supportedActions: ["generateContent"] },
  { name: "models/gemini-2.5-flash", supportedActions: ["generateContent"] },
  { name: "models/gemini-3.8-flash", supportedActions: ["generateContent"] },
  { name: "models/gemini-4-hydrogen", supportedActions: ["generateContent"] },
  { name: "models/gemini-helium", supportedActions: ["generateContent"] },
  { name: "models/gemini-flash-latest", supportedActions: ["generateContent"] },
  { name: "models/gemini-embedding-001", supportedActions: ["embedContent"] },
  { name: "models/gemini-2.5-flash-tts", supportedActions: ["generateContent"] },
  { name: "models/gemini-no-gen", supportedActions: ["countTokens"] },
];
const sortedCurrent = sortGeminiModels(currentList).map((m) => m.id);
assert.ok(!sortedCurrent.includes("gemini-embedding-001"));
assert.ok(!sortedCurrent.includes("gemini-2.5-flash-tts"));
assert.ok(!sortedCurrent.includes("gemini-no-gen"));
assert.ok(sortedCurrent.includes("gemini-2.5-pro"), "Pro 모델도 드롭다운에는 표시되어야 함");
assert.equal(pickLatestFlash(currentList), "gemini-helium");
assert.ok(!pickFlashModels(currentList).includes("gemini-2.5-pro"), "auto-flash는 Pro를 고르지 않음");

// 4. 향후 더 높은 버전의 Flash 모델 출시 시 재배포 없이 자동 최신 전환
const futureList = [
  { name: "models/gemini-helium", supportedActions: ["generateContent"] },
  { name: "models/gemini-5-pro", supportedActions: ["generateContent"] },
  { name: "models/gemini-5-flash", supportedActions: ["generateContent"] },
  { name: "models/gemini-5-flash-lite", supportedActions: ["generateContent"] },
];
assert.equal(pickLatestFlash(futureList), "gemini-5-flash");

// 5. 숫자 없는 신규 Flash 코드명(displayName/description에 Flash 표기)도 자동 우선 선택
const futureCodename = [
  { name: "models/gemini-helium", displayName: "Gemini Helium", supportedActions: ["generateContent"] },
  { name: "models/gemini-lithium", displayName: "Gemini Lithium Flash", supportedActions: ["generateContent"] },
];
assert.equal(isFlashModel(futureCodename[1]), true);
assert.equal(pickLatestFlash(futureCodename), "gemini-lithium");

// 6. fetchGeminiModels 캐싱 및 force 재조회 검증
let calls = 0;
const fakeClient = {
  models: {
    async list() {
      calls++;
      const items = calls === 1
        ? [{ name: "models/gemini-helium" }, { name: "models/gemini-3.8-flash" }]
        : [{ name: "models/gemini-5-flash" }, { name: "models/gemini-helium" }];
      return {
        async *[Symbol.asyncIterator]() {
          for (const x of items) yield x;
        },
      };
    },
  },
};
const first = await fetchGeminiModels(fakeClient);
assert.equal(first.latestFlash, "gemini-helium");
assert.equal(calls, 1);
const cached = await fetchGeminiModels(fakeClient);
assert.equal(cached.latestFlash, "gemini-helium");
assert.equal(calls, 1, "TTL 내에서는 캐시 재사용");
const refreshed = await fetchGeminiModels(fakeClient, { force: true });
assert.equal(refreshed.latestFlash, "gemini-5-flash");
assert.equal(calls, 2, "force=true 시 실시간 재조회");

// 7. 후보 순서 생성: auto-flash vs 직접 입력 커스텀 모델
const autoOrder = buildCandidateOrder({
  pref: AUTO_FLASH,
  flashModels: ["gemini-5-flash", "gemini-helium"],
  fallback: FALLBACK_MODELS,
});
assert.equal(autoOrder[0], "gemini-5-flash");
assert.equal(autoOrder[1], "gemini-helium");

const customOrder = buildCandidateOrder({
  pref: "models/gemini-day0-preview",
  flashModels: ["gemini-helium"],
  fallback: FALLBACK_MODELS,
});
assert.equal(customOrder[0], "gemini-day0-preview", "직접 입력 모델이 최우선 시도되어야 함");
assert.equal(customOrder[1], "gemini-helium");

console.log("OK: models.mjs 테스트 전체 통과");
