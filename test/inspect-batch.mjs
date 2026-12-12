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

console.log("inspect-batch test: PASS");
