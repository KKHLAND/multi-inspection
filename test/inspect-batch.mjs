// 다중 생기부 점검 핵심 엔진 테스트 (파일명 숫자 처리·이름 차단·정렬·규칙 점검·독서 중복 격리·개인정보 마스킹)
import assert from "node:assert/strict";
import { resolveStudentId, compareStudentLabels, cleanManualNumber } from "../public/student-id.js";
import { scrub, inspectText } from "../public/parser.js";
import { runRules, parseCustomTerms } from "../public/inspect-rules.js";

// 1) 파일명 숫자 정규화 & 개인정보(이름) 제거 검증
{
  const used = new Set();
  const a = resolveStudentId("1.pdf", used);
  const b = resolveStudentId("02.pdf", used);
  const c = resolveStudentId("10번.pdf", used);
  const d = resolveStudentId("20305.pdf", used);
  const e = resolveStudentId("2-3-01.pdf", used);
  const f = resolveStudentId("03_홍길동_생기부.pdf", used);
  const g = resolveStudentId("김철수.pdf", used);
  const h = resolveStudentId("1.pdf", used);

  assert.equal(a.label, "1번");
  assert.equal(a.sanitized, false);
  assert.equal(b.label, "2번");
  assert.equal(c.label, "10번");
  assert.equal(d.label, "20305");
  assert.equal(e.label, "2-3-01");

  // 이름이 포함된 파일명에서 이름 문자열이 완전히 제거되어야 한다
  assert.equal(f.label, "3번");
  assert.equal(f.sanitized, true);
  assert.ok(!JSON.stringify(f).includes("홍길동"));

  // 숫자가 전혀 없는 파일명은 익명 번호로 부여되고 이름이 포함되지 않아야 한다
  assert.equal(g.label, "미지정 #1");
  assert.equal(g.noNumber, true);
  assert.ok(!JSON.stringify(g).includes("김철수"));

  // 중복 번호 구분
  assert.equal(h.label, "1번 (2)");
  assert.equal(h.duplicate, true);

  // 자연 숫자 정렬: 1번 < 2번 < 3번 < 10번 < 2-3-01 < 20305 < 미지정 #1
  const sorted = [c.label, g.label, d.label, b.label, a.label, f.label].sort(compareStudentLabels);
  assert.deepEqual(sorted, ["1번", "2번", "3번", "10번", "20305", "미지정 #1"]);

  // 수동 번호 수정 시 한글 이름 입력 차단
  assert.equal(cleanManualNumber("홍길동"), "");
  assert.equal(cleanManualNumber("05"), "5번");
  assert.equal(cleanManualNumber("20309"), "20309");
  assert.equal(cleanManualNumber("2-3-11"), "2-3-11");
}

// 2) 개인정보 마스킹(scrub) 테스트
{
  const stats = { masked: 0 };
  const sample = "연락처 010-1234-5678, 주민번호 080101-3123456, 이메일 test@school.kr, 한국고등학교 재학 중";
  const cleaned = scrub(sample, stats);
  assert.ok(!cleaned.includes("010-1234-5678"));
  assert.ok(!cleaned.includes("080101-3123456"));
  assert.ok(!cleaned.includes("test@school.kr"));
  assert.ok(cleaned.includes("OO고등학교"));
  assert.ok(stats.masked >= 4);
}

// 3) 다중 학생 규칙 점검 및 학생 간 독서 중복 상태 격리 검증
{
  const student1 = {
    attendance: [{ grade: 1, text: "독감으로 인한 결석 2일." }],
    creative: [{ grade: 1, area: "자율활동", hours: 30, text: "교내 체육대회에 참여해 유튜브 영상을 제작함. 역활을 충실히 수행함." }],
    grades: [{ grade: 1, semester: 1, kind: "일반", group: "수학", subject: "수학", credits: 4, rank: 2 }],
    seteuk: [], // 수학 세특 누락
    reading: [{ grade: 1, text: "코스모스(칼 세이건)" }],
    behavior: [{ grade: 1, text: "원묵 축제에서 탁월한 리더십을 발휘함." }],
    meta: { pages: 3, masked: 0, warnings: [], source: "pdf" },
  };
  const student2 = {
    attendance: [],
    creative: [{ grade: 1, area: "진로활동", hours: 20, text: "진로 탐색 활동에서 자료를 정리하고 발표함." }],
    grades: [{ grade: 1, semester: 1, kind: "일반", group: "국어", subject: "국어", credits: 4, rank: 1 }],
    seteuk: [{ grade: 1, kind: "일반", subject: "국어", text: "비문학 지문의 논지 전개 방식을 분석해 발표함." }],
    // 1번 학생과 같은 책이지만 다른 학년(2학년)으로 넣어도 학생 간 상태가 섞이지 않아야 한다
    reading: [{ grade: 2, text: "코스모스(칼 세이건)" }],
    behavior: [{ grade: 1, text: "학급 일에 성실하게 참여하며 배려하는 태도를 보임." }],
    meta: { pages: 2, masked: 0, warnings: [], source: "pdf" },
  };

  const customTerms = parseCustomTerms("원묵 => 학교");
  const r1 = runRules(student1, { customTerms });
  const r2 = runRules(student2, { customTerms });

  // 1번 학생: 대회, 상호명(유튜브), 맞춤법(역활), 질병명(독감), 사용자 지정 금지어(원묵), 과장된 표현(탁월), 세특 누락 의심(수학)
  const cats1 = new Set(r1.map((x) => x.category));
  assert.ok(cats1.has("대회"));
  assert.ok(cats1.has("상호·서비스명"));
  assert.ok(cats1.has("맞춤법"));
  assert.ok(cats1.has("질병명"));
  assert.ok(cats1.has("사용자 지정 금지어"));
  assert.ok(cats1.has("과장된 표현"));
  assert.ok(cats1.has("세특 누락 의심"));

  // 2번 학생: 정상 기록 + 1번 학생과 같은 책(코스모스)이더라도 독서 중복으로 오탐지되면 안 됨
  assert.equal(r2.length, 0, `expected 0 issues for clean student2, got: ${JSON.stringify(r2)}`);

  // inspectText에 성적표 등급 숫자가 들어가지 않고 출결·독서·서술형이 포함되는지 확인
  const t1 = inspectText(student1);
  assert.ok(t1.includes("## 출결상황 특기사항"));
  assert.ok(t1.includes("## 독서활동상황"));
  assert.ok(!t1.includes("2등급"));
}

// 4) 영어 약자 허용·상호명 금지·전공자용 전문 약어 자제 기준 검증
{
  const allowedStudent = {
    attendance: [],
    creative: [
      { grade: 1, area: "진로활동", hours: 15, text: "CEO, PD, UCC, SNS, PPT, IT, TV, PAPS와 관련된 주제를 탐구해 발표함." },
    ],
    grades: [],
    seteuk: [
      { grade: 1, kind: "일반", subject: "통합과학", text: "AI, DNA, LED, GPS, MRI 원리를 조사하고 길이 15cm, 거리 10m, 질량 2kg, 넓이 4m2, 소음 55dB, 기압 1013hPa를 측정해 분석함." },
    ],
    reading: [],
    behavior: [],
  };
  const allowedHits = runRules(allowedStudent);
  assert.equal(allowedHits.length, 0, `expected 0 issues for allowed abbreviations/units, got: ${JSON.stringify(allowedHits)}`);

  const brandStudent = {
    attendance: [],
    creative: [
      { grade: 1, area: "자율활동", hours: 10, text: "YouTube, Instagram, Google, Google Classroom, AWS, LG 사례를 비교 분석함." },
    ],
    grades: [],
    seteuk: [],
    reading: [],
    behavior: [],
  };
  const brandHits = runRules(brandStudent);
  const brandQuotes = new Set(brandHits.filter((x) => x.category === "상호·서비스명" && x.level === "위반").map((x) => x.quote));
  for (const b of ["YouTube", "Instagram", "Google", "Google Classroom", "AWS", "LG"]) {
    assert.ok(brandQuotes.has(b), `expected brand violation for ${b}, got: ${JSON.stringify([...brandQuotes])}`);
  }
  assert.equal(brandHits.filter((x) => x.category === "영문 표기").length, 0, "flagged brand tokens should not be double-flagged as 영문 표기");

  const jargonStudent = {
    attendance: [],
    creative: [],
    grades: [],
    seteuk: [
      { grade: 2, kind: "일반", subject: "생명과학Ⅰ", text: "CRISPR 유전자 편집과 ELISA 분석, FPGA 설계 원리를 비교 탐구함." },
    ],
    reading: [],
    behavior: [],
  };
  const jargonHits = runRules(jargonStudent);
  const enHit = jargonHits.find((x) => x.category === "영문 표기");
  assert.ok(enHit, "expected 영문 표기 warning for specialized jargon abbreviations");
  assert.equal(enHit.level, "주의");
  assert.ok(enHit.quote.includes("CRISPR") && enHit.quote.includes("ELISA") && enHit.quote.includes("FPGA"));
  assert.ok(enHit.fix.includes("학업성적관리위원회"));
}

// 5) 2026 강화 기준(과제형 수행평가·R&E·ISBN·자격증), 대입 블라인드(교명·교훈·상징·학교유형·지역/교육청·대학/기관), 우회 표현(특강·캠프) 및 오탐 방지 검증
{
  const badStudent = {
    attendance: [],
    creative: [
      { grade: 1, area: "자율활동", hours: 20, text: "OO고 축제에서 부스를 운영함. 본교의 특색 사업인 청솔제에 참여하여 활동함. 본교의 교훈인 '성실과 창의'를 실천하며 학교 상징인 목련을 주제로 디자인함." },
      { grade: 1, area: "진로활동", hours: 15, text: "남양주시 소재 하천의 수질을 검사함. 경기도교육청 주최 프로그램에 참여함. OO대학교 교수님의 특강을 듣고 OO박물관 견학 후 소감을 정리함." },
      { grade: 1, area: "동아리활동", hours: 20, text: "과학고 심화 기자재를 활용해 실험함. 외고 전공어 발표활동과 기숙사 생활을 하며 과학 캠프에 참여함." },
    ],
    grades: [],
    seteuk: [
      { grade: 2, kind: "일반", subject: "통합과학", text: "과제형 수행평가로 R&E 활동을 진행하고 ISBN을 등록해 도서를 출간함. 국가기술자격과 IELTS 성적을 바탕으로 탐구함." },
    ],
    reading: [],
    behavior: [],
  };
  const hits = runRules(badStudent);
  const has = (cat, level, qSub) => hits.some((x) => x.category === cat && (!level || x.level === level) && (!qSub || x.quote.includes(qSub)));

  assert.ok(has("학교명", "위반", "OO고"), "OO고 누락");
  assert.ok(has("고교 블라인드(교훈·상징)", "위반", "특색 사업"), "본교 특색 사업 누락");
  assert.ok(has("고교 블라인드(교훈·상징)", "위반", "교훈"), "본교 교훈 누락");
  assert.ok(has("고교 블라인드(교훈·상징)", "위반", "상징"), "학교 상징 누락");
  assert.ok(has("고교 블라인드(지역·지자체)", "위반", "남양주시"), "남양주시 누락");
  assert.ok(has("고교 블라인드(지역·지자체)", "위반", "경기도교육청"), "경기도교육청 누락");
  assert.ok(has("대학명", "위반", "OO대학교"), "OO대학교 누락");
  assert.ok(has("기관명", "위반", "OO박물관"), "OO박물관 누락");
  assert.ok(has("고교 블라인드(학교 유형)", "위반", "과학고"), "과학고 누락");
  assert.ok(has("고교 블라인드(학교 유형)", "위반", "외고"), "외고 누락");
  assert.ok(has("고교 블라인드(학교 유형)", "위반", "기숙사"), "기숙사 누락");
  assert.ok(has("우회 표현(특강·캠프)", "주의", "특강"), "특강 우회 표현 누락");
  assert.ok(has("우회 표현(특강·캠프)", "주의", "캠프"), "캠프 우회 표현 누락");
  assert.ok(has("과제형 수행평가", "위반", "과제형 수행평가"), "과제형 수행평가 누락");
  assert.ok(has("소논문·연구보고서", "주의", "R&E"), "R&E 누락");
  assert.ok(has("논문·출판", "위반", "ISBN"), "ISBN 누락");
  assert.ok(has("자격증", "위반", "국가기술자격"), "국가기술자격 누락");
  assert.ok(has("공인어학·인증시험", "위반", "IELTS"), "IELTS 누락");

  // 올바른 수정 사례 및 일반 어휘 오탐 방지 검증
  const cleanStudent = {
    attendance: [],
    creative: [
      { grade: 1, area: "자율활동", hours: 20, text: "교내 축제에서 부스를 운영함. 학교의 교육 목표를 실천하며 식물을 주제로 디자인함." },
      { grade: 1, area: "진로활동", hours: 15, text: "지역 소재 하천의 수질을 검사함. 교육청 주최 프로그램에 참여함. 지역 박물관 견학 후 탐구 보고서를 정리함." },
    ],
    grades: [],
    seteuk: [
      { grade: 1, kind: "일반", subject: "통합사회", text: "전문 실험 기자재를 활용해 실험함. 전공어 발표 활동에서 역사적 교훈을 분석하고 탐구 소재를 선정해 동영상 플랫폼을 활용한 콘텐츠를 제작함." },
    ],
    reading: [],
    behavior: [],
  };
  const cleanHits = runRules(cleanStudent);
  assert.equal(cleanHits.length, 0, `expected 0 issues for clean blind-compliant text, got: ${JSON.stringify(cleanHits)}`);
}

console.log("inspect-batch test: PASS");
