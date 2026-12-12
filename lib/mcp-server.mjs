// 2026 고등학교 학교생활기록부 점검 MCP 서버 코어 (Zero-dependency, JSON-RPC 2.0 / MCP 2025-03-26)
// - 로컬 stdio(mcp/stdio.mjs)와 원격 Streamable HTTP(/api/mcp, Vercel 서버리스·로컬 서버)가 이 파일을 공용으로 사용한다.
// - 규칙 엔진(public/inspect-rules.js), 개인정보 마스킹(public/parser.js), 점검 지침(lib/inspect-guide.mjs)을 단일 출처로 공유한다.
import {
  INSPECT_AREAS,
  MAX_CHARS,
  EN_OK,
  UNIT_OK,
  neisBytes,
  parseCustomTerms,
  runRules,
} from "../public/inspect-rules.js";
import { scrub } from "../public/parser.js";
import { INSPECT_SYSTEM, INSPECT_RULES } from "./inspect-guide.mjs";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const SERVER_INFO = {
  name: "saenggibu-inspect-mcp",
  version: "1.0.0",
};

const SERVER_INSTRUCTIONS = [
  "2026학년도 고등학교 학교생활기록부(생기부) 기재 금지 항목, 대입 블라인드 원칙(학교·지역 유추 금지), 영어 약자·단위 기준, 나이스 입력 불가 특수문자, 맞춤법·띄어쓰기, 영역별 바이트를 점검하는 MCP 서버입니다.",
  "중요 원칙: 2026학년도 기재요령('생성형 AI 활용 문구 그대로 입력 금지')에 따라, 학생부에 그대로 붙여넣을 완성 문장을 대신 작성하지 말고 문제 구절 지적과 수정 방향·일반화 용어 치환·오탈자 교정만 제시하세요.",
].join(" ");

const BLIND_CATEGORIES = new Set([
  "학교명",
  "고교 블라인드(교훈·상징)",
  "고교 블라인드(학교 유형)",
  "고교 블라인드(지역·지자체)",
  "대학명",
  "기관명",
  "강사·인물명",
  "사용자 지정 금지어",
]);

// ---------------- 참고 문서 (Resources & get_prohibited_rules 공용) ----------------
const RULE_SECTIONS = {
  prohibited_items: `## 1. 주요 기재 금지 항목 (전 항목 공통 · 위반)
어떠한 서술형 항목(세특, 창체, 행특 등)에도 아래 내용은 입력할 수 없습니다.
- **공인어학시험 참여 및 성적**: TOEIC, TOEFL, TEPS, IELTS, OPIc, HSK, JPT, JLPT 등 어학시험 응시 사실과 점수
- **교외 대회 참여 및 수상 실적**: 학교장 미승인 외부 대회 참가·수상(교내 대회도 수상경력 외 서술형 항목 기재 금지, '대회' 용어 자체 금지)
- **자격증 및 인증시험 취득 사실**: 한국사능력검정시험, 민간 자격증, 국가기술자격증 등의 명칭과 취득 여부(자격증 항목 외)
- **논문(학회지) 투고·등재 및 도서 출간**: 소논문(R&E 포함) 작성·투고, 학술지 투고, ISBN 등록 도서 출간 사실
- **지식재산권 출원·등록**: 특허, 실용신안, 상표, 디자인 등의 출원·등록 사실 및 관련 활동
- **어학연수 및 해외 활동 실적**: 해외 봉사활동, 어학연수, 해외 캠프 등 국내 교육과정 외 해외 활동
- **부모(친인척 포함)의 사회·경제적 지위 암시**: 직업명·직종명·직장명·직위명 등 가정 배경 유추 표현
- **장학생·장학금 관련 내용**: 장학금 수혜 사실 및 장학생 선발 내역
- **구체적인 특정 기관명·상호명·브랜드명·강사명**: 특정 대학명, 외부 연구소·기구·단체명, 사교육 기관, 영리 기업·상호명(YouTube·Instagram·Google 등 플랫폼·기업 약자·상표명 포함), 유명인 및 외부 강사명
- **모의고사 및 학력평가 성적**: 전국연합학력평가 및 사설 모의고사 성적·등급·백분위`,

  principles_2026: `## 2. 2026학년도 강화된 작성 원칙 및 금지 행위
- **생성형 AI 활용 문구 그대로 입력 금지**: ChatGPT 등 생성형 AI가 작성한 문장을 서술형 항목에 그대로 붙여넣는 행위는 엄격히 금지됩니다. 교사의 실제 관찰과 평가에 기반해 작성해야 하며, 사실과 다르거나 과장된 기재는 '학생성적 관련 비위'로 간주됩니다.
- **학생 작성 초안 제출 금지**: 학생에게 세특이나 창체 초안을 직접 써서 제출하도록 요구하고 이를 반영하는 행위는 금지됩니다(수업 중 산출물, 자기평가서, 동료평가서, 소감문, 독후감 등은 참고 자료로만 활용 가능).
- **과제형 수행평가 반영 금지**: 사교육이나 부모의 개입이 우려되는 과제형 수행평가 결과는 세특 등에 기재할 수 없으며, 정규 수업 시간 내 교사가 직접 관찰한 과정만 기록합니다.`,

  blind_rules: `## 3. 대입 블라인드 원칙 위반 사례 (학교·지역 유추 금지)
지원자의 출신 고교와 지역을 알 수 없도록 **'인적·학적사항', 수상경력의 '수여기관', 봉사활동의 '장소/주관기관'**을 제외한 모든 영역에서 학교명과 지역명 기재를 금지합니다.

| 위반 유형 | 잘못된 기재 사례 (위반) | 올바른 수정 사례 |
|---|---|---|
| 교명 직접·간접 언급 | "OO고 축제에서 부스를 운영함." / "본교의 특색 사업인 청솔제에 참여하여..." | "교내 축제에서 부스를 운영함." / "학교 축제에 참여하여..." |
| 교훈·교표·교목 언급 | "본교의 교훈인 '성실과 창의'를 실천하며..." / "학교 상징인 목련을 주제로 디자인함." | "학교의 교육 목표를 실천하며..." / "식물을 주제로 디자인함." |
| 학교 유형 암시 | "과학고 심화 기자재를 활용해 실험함." / "외고 전공어 발표대회에서..." / "기숙사 생활을 하며 야간 자율학습에..." | "전문 실험 기자재를 활용해 실험함." / "전공어 발표 활동에서..." / "방과 후 자율학습 시간에..." |
| 지역명 및 지자체 언급 | "남양주시 소재 하천의 수질을 검사함." / "경기도교육청 주최 프로그램에 참여함." | "지역 소재 하천의 수질을 검사함." / "교육청 주최 프로그램에 참여함." |
| 특정 대학·기관 연계 | "OO대학교 교수님의 특강을 듣고..." / "OO박물관 견학 후 보고서를 작성함." | "대학 전문가의 특강을 듣고..." / "지역 박물관 견학 후 보고서를 작성함." |`,

  english_abbreviations: `## 4. 한글 기재 원칙 및 영어 약자·단위 허용 기준
학교생활기록부는 한글 기재가 원칙이지만, 이미 사회적으로 보편화되어 일반 국민도 쉽게 이해할 수 있는 명사나 단위 등은 예외적으로 영어 약자 표기가 허용됩니다.

### 자주 허용되는 영어 약자 예시
- **일상·사회 통용 약어**: CEO, PD, UCC, SNS, PPT, IT, TV, PAPS 등
- **보편화된 과학·기술·의료 용어**: AI, DNA, LED, GPS, MRI 등
- **과학·수학 단위**: cm, m, kg 등 (m², mL, dB, hPa 등 표준 단위 포함)
- **기타 예외**: 외국인 성명, 도서명·저자명

### 주의해야 할 기준
- **상호명·브랜드명 금지 (위반)**: YouTube, Instagram, Google 등 특정 플랫폼·기업명 약자나 상표명은 기재할 수 없습니다.
- **전공자용 전문 약어 자제 (주의)**: 해당 교과 전공자가 아닌 일반인이 보기에 낯선 전문 용어 약자는 한글로 풀어쓰는 것이 안전합니다.
- **최종 판단 기준**: 보편화된 명사 해당 여부와 기재 적절성은 입력 주체인 교사 및 학교 학업성적관리위원회(또는 해당 학년도 학교생활기록부 기재요령) 기준에 따릅니다.`,

  evasion_tips: `## 5. 실무 점검 팁 (우회 표현 주의)
금지어를 피하기 위해 영문 약어나 우회적인 표현을 쓰는 것도 점검 대상입니다.
- **사교육·대회 우회 표현**: '올림피아드', '경시대회'('위반'), '특강', '캠프'('주의') 대신 '교과 심화 탐구 활동', '주제 발표 활동' 등 교육과정 내 활동 용어로 순화합니다.
- **플랫폼·기업명 일반화**: '유튜브 영상 제작' → '동영상 플랫폼을 활용한 콘텐츠 제작', '인스타그램 홍보' → '누리소통망(SNS)을 통한 홍보'로 일반화합니다.`,

  special_chars: `## 6. 나이스(NEIS) 입력 불가·변환 대상 특수문자
- **저장 오류 가운뎃점 (위반)**: 일본어 가운뎃점(・)·큰 점(•) 금지 → 자음 \`ㅁ\`+한자 키로 입력하는 가운뎃점(·, U+00B7)만 허용
- **제목 기호 (주의)**: 겹낫표·홑낫표·꺾쇠(\`『 』 「 」 《 》 〈 〉\`) → 작은따옴표(' ') 또는 큰따옴표(" ")
- **화살표·수식 기호 (주의)**: \`→ ← ↔ = < > +\` → 문장으로 풀어 씀(예: 'A → B' 대신 'A에서 B로')
- **글머리 기호·별표·문단 번호 (주의)**: \`• ▪ ※ * # @ ①\`·\`1)\`·\`가.\` → 삭제하거나 가운뎃점(·)·문장으로 이어 씀`,

  area_limits: `## 7. 2026학년도 영역별 최대 글자 수·바이트 기준 (NEIS)
NEIS는 한글 1자 = 3바이트, 줄바꿈 = 2바이트, 영문·숫자·공백·기호 = 1바이트로 계산합니다.
- **자율활동**: 500자 (1,500바이트)
- **동아리활동**: 500자 (1,500바이트)
- **진로활동**: 500자 (1,500바이트, 종전 700자에서 축소)
- **세부능력 및 특기사항**: 과목당 500자 (1,500바이트, 1·2학년 공통과목은 1·2학기 합산 500자)
- **행동특성 및 종합의견**: 300자 (900바이트, 종전 500자에서 축소)`,
};

// ---------------- 내부 헬퍼 ----------------
function normalizeArea(area) {
  return INSPECT_AREAS.includes(area) ? area : "세부능력및특기사항";
}

function buildRecord(text, area, grade = 1, subject = "") {
  const g = Number.isInteger(grade) && grade >= 0 && grade <= 3 ? grade : 1;
  const sub = String(subject || "");
  if (area === "출결상황") return { attendance: [{ grade: g, text }] };
  if (area === "자율활동" || area === "동아리활동" || area === "진로활동") {
    return { creative: [{ grade: g, area, hours: 1, text }] };
  }
  if (area === "세부능력및특기사항") {
    return { seteuk: [{ grade: g, kind: "일반", subject: sub || "교과", text }] };
  }
  if (area === "독서활동상황") return { reading: [{ grade: g, text }] };
  if (area === "행동특성및종합의견") return { behavior: [{ grade: g, text }] };
  return { rawText: text };
}

function summarizeCounts(items) {
  const counts = { total: items.length, 위반: 0, 주의: 0, 확인: 0 };
  for (const it of items) if (counts[it.level] !== undefined) counts[it.level]++;
  return counts;
}

function formatItemsMarkdown(title, items, { area, maskedCount = 0, extraNote = "" } = {}) {
  const counts = summarizeCounts(items);
  const lines = [
    `# ${title}`,
    `- 영역: ${area || "공통"} | 총 **${counts.total}건** (위반 ${counts.위반} · 주의 ${counts.주의} · 확인 ${counts.확인})${maskedCount ? ` | 개인정보 패턴 ${maskedCount}건 마스킹됨` : ""}`,
  ];
  if (extraNote) lines.push(`- 참고: ${extraNote}`);
  lines.push("");

  if (!items.length) {
    lines.push("규칙 기반으로 탐지된 위반·주의 항목이 없습니다. (문맥상 과장·단순 나열·AI 대필 의심 여부는 교사가 원본에서 최종 확인하세요.)");
    return lines.join("\n");
  }

  for (const [idx, it] of items.entries()) {
    lines.push(`${idx + 1}. **[${it.level}] ${it.category}** — \`${it.quote}\``);
    if (it.context) lines.push(`   - 문맥: ${it.context}`);
    lines.push(`   - 사유: ${it.problem}`);
    lines.push(`   - 근거: ${it.basis}`);
    lines.push(`   - 수정 방향: ${it.fix}`);
  }
  return lines.join("\n");
}

function analyzeEnglishTokens(rawText) {
  const hits = runRules(buildRecord(rawText, "세부능력및특기사항"));
  const brandItems = hits.filter((x) => x.category === "상호·서비스명" || x.category === "대학명" || x.category === "공인어학·인증시험" || x.category === "논문·출판" || x.category === "자격증" || x.category === "소논문·연구보고서" || x.category === "MOOC·방과후");
  const schoolItems = hits.filter((x) => x.category === "학교 표현 규정(영문 약어)");
  const flaggedTokens = new Set(
    brandItems.flatMap((x) => {
      const q = x.quote.toLowerCase();
      return [q, ...q.split(/\s+/)];
    })
  );

  const tokens = [
    ...new Set(
      (rawText.match(/[A-Za-z][A-Za-z0-9&\-]*[A-Za-z0-9]|(?<![A-Za-z])[A-Za-z](?=[0-9])|(?<=\d)\s?(?:m|g|L|s|N|J|W|V|A|K)(?![A-Za-z])/g) || [])
        .map((w) => w.trim())
    ),
  ].filter((w) => !/^O+$/.test(w));

  const allowed = [];
  const prohibited = [];
  const caution = [];

  for (const w of tokens) {
    const lower = w.toLowerCase();
    const upper = w.toUpperCase();
    const brandHit = brandItems.find((x) => x.quote.toLowerCase() === lower || x.quote.toLowerCase().split(/\s+/).includes(lower));
    if (brandHit) {
      prohibited.push({ token: w, level: brandHit.level, category: brandHit.category, fix: brandHit.fix });
      continue;
    }
    const schoolHit = schoolItems.find((x) => x.quote.toLowerCase() === lower);
    if (schoolHit) {
      caution.push({ token: w, reason: "학교 표현 규정에서 한글 표기 권장", fix: schoolHit.fix });
      continue;
    }
    if (w.length === 1 || UNIT_OK.has(w) || EN_OK.has(upper)) {
      const kind = w.length === 1 || UNIT_OK.has(w) || /^(?:CM|MM|KM|KG|MG|ML|KCAL|HZ|KHZ|MHZ|GHZ|KW|KWH|NM|MPA|KPA|HPA)$/.test(upper)
        ? "과학·수학 단위"
        : "사회적 보편 약어·과학/기술/의료 용어";
      allowed.push({ token: w, kind });
      continue;
    }
    if (!flaggedTokens.has(lower)) {
      caution.push({
        token: w,
        reason: "보편 허용 목록 밖 영문(비전공자·일반인에게 낯선 전공자용 전문 약어 여부 검토 필요)",
        fix: "한글로 풀어쓰는 것이 안전합니다(외국인 성명·도서명·저자명 제외, 최종 판단은 교사 및 학업성적관리위원회 기준).",
      });
    }
  }

  return { allowed, prohibited, caution };
}

// ---------------- Tool Definitions ----------------
export const MCP_TOOLS = [
  {
    name: "inspect_saenggibu_text",
    description:
      "2026학년도 고등학교 학교생활기록부(생기부) 기재요령·대입 블라인드 원칙·영어 약자 기준·맞춤법/띄어쓰기·나이스 특수문자 규칙으로 입력 텍스트를 즉시 점검합니다. 위반/주의/확인 항목과 수정 방향(완성 문장 대필 없음)을 반환합니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "점검할 생기부 문장 또는 영역 텍스트" },
        area: {
          type: "string",
          enum: INSPECT_AREAS,
          default: "세부능력및특기사항",
          description: "생기부 영역 (기본값: 세부능력및특기사항)",
        },
        grade: { type: "integer", minimum: 0, maximum: 3, default: 1, description: "학년 (1~3, 모르면 0)" },
        subject: { type: "string", description: "세부능력및특기사항일 때 과목명 (선택)" },
        custom_terms: {
          type: "string",
          description: "학교 고유 금지어 목록 (한 줄에 하나, '금지어 => 바꿀 말' 형식. 예: '원묵 => 학교\\n청솔제 => 교내 축제')",
        },
        mask_pii: {
          type: "boolean",
          default: true,
          description: "주민번호·전화번호·이메일·학교명 패턴을 자동 마스킹한 뒤 점검할지 여부 (기본값: true)",
        },
      },
      required: ["text"],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "check_blind_violations",
    description:
      "대입 블라인드 원칙(교명 직접·간접 언급, 교훈·교표·교목·학교 상징, 과학고·외고·자사고·기숙사 등 학교 유형 암시, 지역명·지자체·지역 교육청, 특정 대학·기관·강사명) 위반 사례만 집중 점검합니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "블라인드 원칙 위반 여부를 확인할 생기부 텍스트" },
        area: {
          type: "string",
          enum: INSPECT_AREAS,
          default: "세부능력및특기사항",
          description: "생기부 영역 (기본값: 세부능력및특기사항)",
        },
        custom_terms: {
          type: "string",
          description: "우리 학교 고유 명칭(학교명·축제명·별칭 등, '금지어 => 바꿀 말' 형식)",
        },
      },
      required: ["text"],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "check_english_abbreviations",
    description:
      "생기부 텍스트에 포함된 영어 약자·단위·상호명을 2026 기준(일상 통용 약어·보편화된 과학/기술/의료 용어·과학/수학 단위 허용, 상호명·브랜드명 금지, 전공자용 전문 약어 자제)으로 판별합니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "영어 약자·단위 허용 여부를 확인할 생기부 문장 또는 단어 목록" },
      },
      required: ["text"],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_prohibited_rules",
    description:
      "2026학년도 고등학교 생기부 기재 금지 항목, 강화된 작성 원칙(생성형 AI 문구·학생 초안·과제형 수행평가), 대입 블라인드 원칙 위반/수정 사례표, 영어 약자 기준, 실무 우회 표현 팁을 주제별 또는 키워드로 조회합니다.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: ["all", "prohibited_items", "principles_2026", "blind_rules", "english_abbreviations", "evasion_tips", "special_chars", "area_limits"],
          default: "all",
          description: "조회할 규정 주제 (기본값: all)",
        },
        query: {
          type: "string",
          description: "특정 키워드 검색 (선택. 예: 'R&E', '기숙사', '경기도교육청', 'AI', '특강', '과제형')",
        },
      },
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "check_neis_bytes",
    description:
      "2026학년도 NEIS 기준(한글 3바이트, 줄바꿈 2바이트, 영문·숫자·공백 1바이트)으로 텍스트의 바이트 수와 영역별 최대 글자 수 초과 여부를 계산합니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "바이트·글자 수를 계산할 생기부 텍스트" },
        area: {
          type: "string",
          enum: Object.keys(MAX_CHARS),
          default: "세부능력및특기사항",
          description: "영역 (자율활동·동아리활동·진로활동·세부능력및특기사항 500자, 행동특성및종합의견 300자)",
        },
      },
      required: ["text"],
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
];

// ---------------- Resource Definitions ----------------
export const MCP_RESOURCES = [
  {
    uri: "saenggibu://rules/2026-guide",
    name: "2026 고등학교 생기부 점검 기준 전문",
    description: "2026학년도 학교생활기록부 기재요령·현장점검 도움자료·대입 블라인드·학교 표현 규정 요약",
    mimeType: "text/markdown",
  },
  {
    uri: "saenggibu://rules/blind-examples",
    name: "대입 블라인드 원칙 위반 사례 및 수정 예시",
    description: "교명·교훈/상징·학교 유형·지역명/지자체·특정 대학/기관 위반 사례와 올바른 수정 예시표",
    mimeType: "text/markdown",
  },
  {
    uri: "saenggibu://rules/english-abbreviations",
    name: "생기부 영어 약자·단위 허용 및 주의 기준",
    description: "보편화된 영어 약자·과학/수학 단위 허용 목록과 상호명 금지·전공자용 약어 자제 기준",
    mimeType: "text/markdown",
  },
];

// ---------------- Prompt Definitions ----------------
export const MCP_PROMPTS = [
  {
    name: "inspect_saenggibu_deep",
    description: "2026학년도 기재요령·대입 블라인드·영어 약자·맞춤법 기준으로 생기부 기록을 정밀 점검하는 프롬프트(완성 문장 대필 금지 원칙 포함)",
    arguments: [
      { name: "text", description: "점검할 생기부 텍스트", required: true },
      { name: "area", description: "영역명 (예: 세부능력및특기사항, 자율활동, 행동특성및종합의견)", required: false },
    ],
  },
  {
    name: "blind_check_review",
    description: "대입 블라인드 원칙(학교·지역 유추 금지) 위반 여부와 일반화 표현을 집중 검토하는 프롬프트",
    arguments: [
      { name: "text", description: "검토할 생기부 텍스트", required: true },
    ],
  },
];

// ---------------- Tool Execution ----------------
function executeTool(name, args = {}) {
  if (name === "inspect_saenggibu_text") {
    const raw = typeof args.text === "string" ? args.text : "";
    if (!raw.trim()) return { isError: true, content: [{ type: "text", text: "오류: 점검할 `text`를 입력하세요." }] };
    const area = normalizeArea(args.area);
    const stats = { masked: 0 };
    const text = args.mask_pii === false ? raw : scrub(raw, stats);
    const customTerms = parseCustomTerms(args.custom_terms || "");
    const items = runRules(buildRecord(text, area, args.grade, args.subject), { customTerms });
    const bytes = neisBytes(text);
    const maxChars = MAX_CHARS[area] || null;
    const summary = summarizeCounts(items);
    const md = formatItemsMarkdown("2026 생기부 규칙 점검 결과", items, {
      area: args.subject && area === "세부능력및특기사항" ? `${area} (${args.subject})` : area,
      maskedCount: stats.masked,
      extraNote: maxChars ? `NEIS 기준 ${bytes}바이트 / 최대 ${maxChars * 3}바이트(${maxChars}자)` : `NEIS 기준 ${bytes}바이트`,
    });
    return {
      content: [{ type: "text", text: md }],
      structuredContent: { area, summary, neisBytes: bytes, maxBytes: maxChars ? maxChars * 3 : null, maskedPiiCount: stats.masked, items },
    };
  }

  if (name === "check_blind_violations") {
    const raw = typeof args.text === "string" ? args.text : "";
    if (!raw.trim()) return { isError: true, content: [{ type: "text", text: "오류: 점검할 `text`를 입력하세요." }] };
    const area = normalizeArea(args.area);
    const stats = { masked: 0 };
    const text = scrub(raw, stats);
    const customTerms = parseCustomTerms(args.custom_terms || "");
    const all = runRules(buildRecord(text, area), { customTerms });
    const items = all.filter((x) => BLIND_CATEGORIES.has(x.category));
    const md = formatItemsMarkdown("대입 블라인드 원칙 점검 결과", items, {
      area,
      maskedCount: stats.masked,
      extraNote: "인적·학적사항, 수상경력 수여기관, 봉사활동 장소/주관기관을 제외한 모든 영역에서 학교·지역 유추 표현을 금지합니다.",
    });
    return {
      content: [{ type: "text", text: md }],
      structuredContent: { area, summary: summarizeCounts(items), maskedPiiCount: stats.masked, items },
    };
  }

  if (name === "check_english_abbreviations") {
    const raw = typeof args.text === "string" ? args.text : "";
    if (!raw.trim()) return { isError: true, content: [{ type: "text", text: "오류: 확인할 `text`를 입력하세요." }] };
    const res = analyzeEnglishTokens(raw);
    const lines = ["# 영어 약자·단위·상호명 점검 결과", ""];
    lines.push(`- **허용 (보편 약어·단위)**: ${res.allowed.length ? res.allowed.map((x) => `\`${x.token}\`(${x.kind})`).join(", ") : "없음"}`);
    lines.push(`- **금지 (상호·브랜드·기재불가 영문)**: ${res.prohibited.length ? res.prohibited.map((x) => `\`${x.token}\` [${x.level}·${x.category}: ${x.fix}]`).join(", ") : "없음"}`);
    lines.push(`- **주의 (전공자용 전문 약어·한글 권장)**: ${res.caution.length ? res.caution.map((x) => `\`${x.token}\` (${x.reason} → ${x.fix})`).join("; ") : "없음"}`);
    lines.push("", "> 최종 판단 기준: 보편화된 명사 해당 여부와 기재 적절성은 입력 주체인 교사 및 학교 학업성적관리위원회(또는 해당 학년도 학교생활기록부 기재요령) 기준에 따릅니다.");
    return {
      content: [{ type: "text", text: lines.join("\n") }],
      structuredContent: res,
    };
  }

  if (name === "get_prohibited_rules") {
    const topic = args.topic && RULE_SECTIONS[args.topic] ? args.topic : "all";
    const query = String(args.query || "").trim();
    let text = topic === "all" ? Object.values(RULE_SECTIONS).join("\n\n") : RULE_SECTIONS[topic];
    if (query) {
      const qLower = query.toLowerCase();
      const matched = text
        .split("\n")
        .filter((line) => line.startsWith("#") || line.toLowerCase().includes(qLower));
      const bodyLines = matched.filter((l) => !l.startsWith("#"));
      text = bodyLines.length
        ? `# ‘${query}’ 관련 생기부 점검 기준 검색 결과\n\n${matched.join("\n")}`
        : `‘${query}’에 직접 일치하는 조항을 찾지 못했습니다. 전체 기준을 조회하려면 \`topic: "all"\`로 호출하세요.`;
    }
    return {
      content: [{ type: "text", text }],
      structuredContent: { topic, query: query || null, allowedAbbreviationsCount: EN_OK.size, allowedUnitsCount: UNIT_OK.size },
    };
  }

  if (name === "check_neis_bytes") {
    const raw = typeof args.text === "string" ? args.text : "";
    const area = MAX_CHARS[args.area] ? args.area : "세부능력및특기사항";
    const maxChars = MAX_CHARS[area];
    const maxBytes = maxChars * 3;
    const bytes = neisBytes(raw);
    const chars = [...raw].length;
    const exceeded = bytes > maxBytes;
    const remainBytes = maxBytes - bytes;
    const md = [
      `# NEIS 바이트·글자 수 점검 (${area})`,
      `- 현재 분량: **${bytes}바이트** (문자 수 ${chars}자, 한글 환산 약 ${Math.ceil(bytes / 3)}자)`,
      `- 2026 기준 한도: **${maxBytes}바이트** (${maxChars}자)`,
      `- 판정: ${exceeded ? `**초과 (+${bytes - maxBytes}바이트, 한글 약 ${Math.ceil((bytes - maxBytes) / 3)}자 줄여야 함)**` : `적정 (여유 ${remainBytes}바이트, 한글 약 ${Math.floor(remainBytes / 3)}자)`}`,
    ].join("\n");
    return {
      content: [{ type: "text", text: md }],
      structuredContent: { area, bytes, chars, maxChars, maxBytes, exceeded, remainBytes },
    };
  }

  return { isError: true, content: [{ type: "text", text: `알 수 없는 도구입니다: ${name}` }] };
}

function readResource(uri) {
  if (uri === "saenggibu://rules/2026-guide") {
    return { contents: [{ uri, mimeType: "text/markdown", text: INSPECT_RULES }] };
  }
  if (uri === "saenggibu://rules/blind-examples") {
    return { contents: [{ uri, mimeType: "text/markdown", text: RULE_SECTIONS.blind_rules }] };
  }
  if (uri === "saenggibu://rules/english-abbreviations") {
    return { contents: [{ uri, mimeType: "text/markdown", text: RULE_SECTIONS.english_abbreviations }] };
  }
  return null;
}

function getPrompt(name, args = {}) {
  const text = String(args.text || "").trim();
  const area = args.area ? String(args.area) : "세부능력및특기사항";
  if (name === "inspect_saenggibu_deep") {
    return {
      description: "2026학년도 고등학교 생기부 정밀 점검 프롬프트",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `${INSPECT_SYSTEM}\n\n${INSPECT_RULES}\n\n[점검 대상 — 영역: ${area}]\n${text || "(여기에 생기부 텍스트를 붙여넣으세요)"}\n\n위 기록을 먼저 \`inspect_saenggibu_text\` 도구로 1차 점검한 뒤, 문맥상 문제(생성형 AI 대필 의심, 학생 작성 초안·1인칭 서술, 과제형 수행평가, 과장·단순 나열, 블라인드 간접 유추, 비문·어법)까지 빠짐없이 정리해 주세요. 학생부에 그대로 입력할 완성 문장은 대필하지 말고 수정 방향과 용어 치환만 제시하세요.`,
          },
        },
      ],
    };
  }
  if (name === "blind_check_review") {
    return {
      description: "대입 블라인드 원칙 집중 검토 프롬프트",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `${RULE_SECTIONS.blind_rules}\n\n[검토 대상 텍스트]\n${text || "(여기에 생기부 텍스트를 붙여넣으세요)"}\n\n\`check_blind_violations\` 도구를 함께 활용해 출신 고교나 지역이 직·간접적으로 유추되는 표현을 모두 찾아내고, 블라인드 원칙을 준수하는 일반화 방향을 제시해 주세요.`,
          },
        },
      ],
    };
  }
  return null;
}

// ---------------- JSON-RPC 2.0 Dispatcher ----------------
const rpcOk = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: data !== undefined ? { code, message, data } : { code, message },
});

async function handleSingleMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcErr(msg?.id, -32600, "Invalid Request");
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const { id, method, params = {} } = msg;

  // 알림(notification)은 응답을 보내지 않는다
  if (!hasId) {
    if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
    return null;
  }

  try {
    if (method === "initialize") {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
      return rpcOk(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    }
    if (method === "ping") return rpcOk(id, {});
    if (method === "tools/list") return rpcOk(id, { tools: MCP_TOOLS });
    if (method === "tools/call") {
      if (!params || typeof params.name !== "string") return rpcErr(id, -32602, "Invalid params: tool name required");
      return rpcOk(id, executeTool(params.name, params.arguments || {}));
    }
    if (method === "resources/list") return rpcOk(id, { resources: MCP_RESOURCES });
    if (method === "resources/read") {
      if (!params || typeof params.uri !== "string") return rpcErr(id, -32602, "Invalid params: resource uri required");
      const res = readResource(params.uri);
      if (!res) return rpcErr(id, -32002, `Resource not found: ${params.uri}`);
      return rpcOk(id, res);
    }
    if (method === "prompts/list") return rpcOk(id, { prompts: MCP_PROMPTS });
    if (method === "prompts/get") {
      if (!params || typeof params.name !== "string") return rpcErr(id, -32602, "Invalid params: prompt name required");
      const prompt = getPrompt(params.name, params.arguments || {});
      if (!prompt) return rpcErr(id, -32602, `Unknown prompt: ${params.name}`);
      return rpcOk(id, prompt);
    }
    return rpcErr(id, -32601, `Method not found: ${method}`);
  } catch (e) {
    return rpcErr(id, -32603, e?.message || "Internal error");
  }
}

export async function handleMcpPayload(payload) {
  if (Array.isArray(payload)) {
    if (!payload.length) return rpcErr(null, -32600, "Invalid Request: empty batch");
    const out = [];
    for (const item of payload) {
      const r = await handleSingleMessage(item);
      if (r !== null) out.push(r);
    }
    return out.length ? out : null;
  }
  return handleSingleMessage(payload);
}

// ---------------- Streamable HTTP (Vercel / Node HTTP) 핸들러 ----------------
function readRawJson(req) {
  if (req.body !== undefined) {
    if (typeof req.body === "string") {
      try { return Promise.resolve(JSON.parse(req.body)); }
      catch { return Promise.reject(new Error("PARSE_ERROR")); }
    }
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error("TOO_LARGE")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(new Error("PARSE_ERROR")); }
    });
    req.on("error", reject);
  });
}

export async function handleMcpHttp(req, res) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
    "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
    "Cache-Control": "no-store",
  };

  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    return res.end();
  }
  if (req.method === "DELETE") {
    res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.method === "GET") {
    // Stateless Streamable HTTP MCP 서버는 SSE GET 스트림을 제공하지 않을 때 405 반환
    res.writeHead(405, { ...cors, Allow: "POST, DELETE, OPTIONS", "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({
      error: "Method Not Allowed: use POST with JSON-RPC 2.0 payload",
      server: SERVER_INFO,
      protocolVersion: LATEST_PROTOCOL_VERSION,
    }));
  }
  if (req.method !== "POST") {
    res.writeHead(405, { ...cors, Allow: "POST, DELETE, OPTIONS" });
    return res.end();
  }

  let body;
  try {
    body = await readRawJson(req);
  } catch (e) {
    if (e?.message === "TOO_LARGE") {
      res.writeHead(413, { ...cors, "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(rpcErr(null, -32600, "Request body too large")));
    }
    res.writeHead(400, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify(rpcErr(null, -32700, "Parse error: invalid JSON")));
  }

  const response = await handleMcpPayload(body);
  if (response === null) {
    res.writeHead(202, cors);
    return res.end();
  }
  res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8" });
  return res.end(JSON.stringify(response));
}
