// 다중 생기부 점검 핵심 엔진 테스트 (파일명 숫자 처리·이름 차단·정렬·규칙 점검·독서 중복 격리·개인정보 마스킹·나이스 엑셀)
import assert from "node:assert/strict";
import { resolveStudentId, allocateStudentLabel, formatNeisStudentNumber, compareStudentLabels, cleanManualNumber } from "../public/student-id.js";
import { scrub, inspectText } from "../public/parser.js";
import { runRules, parseCustomTerms } from "../public/inspect-rules.js";
import { recordToWorkbook, workbookToEntries, mergeRecords, recordCount } from "../public/formats.js";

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

// SheetJS 최소 어댑터 (Node 테스트용 — 브라우저에서는 SheetJS가 같은 인터페이스 제공)
const MockXLSX = {
  utils: {
    book_new: () => ({ SheetNames: [], Sheets: {} }),
    aoa_to_sheet: (rows) => ({ __rows: rows }),
    book_append_sheet: (wb, ws, name) => { wb.SheetNames.push(name); wb.Sheets[name] = ws; },
    sheet_to_json: (ws) => (ws.__rows || []).map((r) => r.map((v) => (v == null ? "" : String(v)))),
  },
};

// 4) 나이스(NEIS) 학생 번호 정규화 & 이름 차단 검증
{
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "1/6" }), "2-1-6");
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "01/06" }), "2-1-6");
  assert.equal(formatNeisStudentNumber({ grade: "", classNum: "1/6" }), "1-6");
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "2/1/6" }), "2-1-6");
  // 엑셀이 "1/6"을 날짜로 자동 변환한 경우 복원
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "1/6/26" }), "2-1-6");
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "2026-01-06" }), "2-1-6");
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "1월 6일" }), "2-1-6");
  // 반·번호 분리 열
  assert.equal(formatNeisStudentNumber({ grade: "2", classNo: "3", studentNo: "15" }), "2-3-15");
  assert.equal(formatNeisStudentNumber({ studentNo: "7" }), "7번");
  // 반/번호 칸에 이름이 섞여 있어도 숫자만 추출하고 이름은 완전 차단
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "1/6 김민겸" }), "2-1-6");
  assert.equal(formatNeisStudentNumber({ grade: "2", classNum: "김민겸" }), "");
  assert.equal(formatNeisStudentNumber({ grade: "", classNum: "" }), "");

  // 자연 숫자 정렬 확인
  const neisSorted = ["2-8-25", "2-1-14", "2-1-6", "2-2-1", "미지정 #1", "2-1-4"].sort(compareStudentLabels);
  assert.deepEqual(neisSorted, ["2-1-4", "2-1-6", "2-1-14", "2-2-1", "2-8-25", "미지정 #1"]);
}

// 5) 나이스(NEIS) 과목별세부능력및특기사항 업로드 엑셀 파싱 & 개인정보 완전 제외 검증
{
  const wb = MockXLSX.utils.book_new();
  const rows = [
    ["학년도", "학기", "학년", "학생개인번호", "과목", "과목코드", "반/번호", "성명", "학적변동\n구분", "세부능력 및 특기사항", "영재·발명교육 기록사항"],
    ["2026", "2", "2", "2025000380", "세계 문화와 영어", "0003000041", "1/6", "김민겸", "재학", "스마트폰 없는 하루의 일화를 소재로 영문 글쓰기를 시도하고 문화 차이를 분석함.", ""],
    ["2026", "2", "2", "2025000424", "세계 문화와 영어", "0003000041", "2/1", "BATBAYAR KHULAN", "재학", " 외국인 여행자를 위한 한국의 인사법과 대중교통 에티켓을 주제로 영문 안내 글을 작성함.", ""],
    ["2026", "2", "2", "2025000347", "세계 문화와 영어", "0003000041", "8/25", "한예슬", "재학", "유네스코 세계유산 협약과 주요 유산의 보존 가치를 다룬 영문 자료를 독해함.", "창의적 발명 아이디어를 영문으로 정리해 발표함."],
    // 내용 비어 있는 행은 건너뛰되 개인정보가 절대 남지 않아야 함
    ["2026", "2", "2", "2025000999", "세계 문화와 영어", "0003000041", "3/5", "미작성학생", "전출", "", ""],
    // 번호·학년·과목이 비어 있지만 본문이 있는 행(첨부 2번 파일 29행 패턴) → 미지정 번호 + 단일 과목/학년 승계
    ["", "", "", "", "", "", "", "", "", "식품공학에 대한 학문적 관심을 바탕으로 학교 급식 문화를 영어로 비교 분석함.", ""],
  ];
  MockXLSX.utils.book_append_sheet(wb, MockXLSX.utils.aoa_to_sheet(rows), "과목별세부능력및특기사항");

  const parsed = workbookToEntries(MockXLSX, wb, "xlsx");
  assert.equal(parsed.mode, "neis");
  assert.equal(parsed.students.length, 4);
  assert.equal(parsed.skippedEmpty, 1);

  const used = new Set();
  const mapped = parsed.students.map((s) => ({ ...s, meta: allocateStudentLabel(s.rawLabel, used) }));
  assert.deepEqual(mapped.map((m) => m.meta.label), ["2-1-6", "2-2-1", "2-8-25", "미지정 #1"]);
  assert.equal(mapped[3].meta.noNumber, true);

  // 번호·과목 비어 있는 보충 행이 단일 시트 학년(2)·과목('세계 문화와 영어')을 승계해 '개인별 세특' 오탐지가 나지 않아야 함
  assert.equal(mapped[3].record.seteuk[0].grade, 2);
  assert.equal(mapped[3].record.seteuk[0].subject, "세계 문화와 영어");
  assert.equal(runRules(mapped[3].record).filter((x) => x.category === "개인별 세특").length, 0);

  // 영재·발명교육 기록사항도 별도 세특 항목으로 포함되어야 함
  assert.equal(mapped[2].record.seteuk.length, 2);
  assert.ok(mapped[2].record.seteuk[1].subject.includes("영재·발명교육"));

  // 규칙 점검 동작 확인 (8/25 학생의 '유네스코' → 상호·서비스명 위반)
  const rules25 = runRules(mapped[2].record);
  assert.ok(rules25.some((x) => x.category === "상호·서비스명" && x.quote === "유네스코"));

  // 핵심 개인정보 보호 검증: 성명·학생개인번호·학적변동구분이 어떤 출력에도 없어야 함
  const dump = JSON.stringify(mapped) + mapped.map((m) => inspectText(m.record)).join("\n");
  for (const banned of ["김민겸", "BATBAYAR", "KHULAN", "한예슬", "미작성학생", "2025000380", "2025000424", "2025000347", "2025000999", "재학", "전출"]) {
    assert.ok(!dump.includes(banned), `PRIVACY LEAK: found "${banned}" in NEIS parsed output`);
  }
}

// 6) 나이스 다중 시트/영역(창체·행특·독서·출결) + 같은 학생 번호 병합 & 학기 구분 검증
{
  const wb1 = MockXLSX.utils.book_new();
  MockXLSX.utils.book_append_sheet(wb1, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학기", "학년", "학생개인번호", "과목", "반/번호", "성명", "세부능력 및 특기사항"],
    ["2026", "1", "2", "2025000111", "국어", "1/6", "홍길동", "1학기 문학 작품을 비판적으로 감상하고 발표함."],
  ]), "과목별세부능력및특기사항");
  MockXLSX.utils.book_append_sheet(wb1, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학년", "반", "번호", "성명", "특기사항"],
    ["2026", "2", "1", "6", "홍길동", "학급 회의에서 의견을 체계적으로 정리하고 합의를 이끌어냄."],
  ]), "자율활동");
  MockXLSX.utils.book_append_sheet(wb1, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학년", "반/번호", "성명", "행동특성 및 종합의견"],
    ["2026", "2", "1/6", "홍길동", "학급 회의에서 의견을 체계적으로 정리하고 합의를 이끌어냄."],
  ]), "행동특성및종합의견");
  MockXLSX.utils.book_append_sheet(wb1, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학년", "반/번호", "성명", "독서활동상황"],
    ["2026", "2", "1/6", "홍길동", "코스모스(칼 세이건)"],
  ]), "독서활동상황");
  MockXLSX.utils.book_append_sheet(wb1, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학년", "반/번호", "성명", "특기사항"],
    ["2026", "2", "1/6", "홍길동", "독감으로 2일 결석함."],
  ]), "출결상황");

  const p1 = workbookToEntries(MockXLSX, wb1, "xlsx");
  assert.equal(p1.mode, "neis");
  assert.equal(p1.students.length, 1);
  assert.equal(p1.students[0].rawLabel, "2-1-6");

  // 2학기 국어 세특 추가 병합 → (1학기)국어 / (2학기)국어로 구분
  const wb2 = MockXLSX.utils.book_new();
  MockXLSX.utils.book_append_sheet(wb2, MockXLSX.utils.aoa_to_sheet([
    ["학년도", "학기", "학년", "학생개인번호", "과목", "반/번호", "성명", "세부능력 및 특기사항"],
    ["2026", "2", "2", "2025000111", "국어", "1/6", "홍길동", "2학기 비문학 지문의 논증 구조를 분석함."],
  ]), "과목별세부능력및특기사항");
  const p2 = workbookToEntries(MockXLSX, wb2, "xlsx");
  const merged = mergeRecords(p1.students[0].record, p2.students[0].record);

  assert.deepEqual(merged.seteuk.map((s) => s.subject), ["(1학기)국어", "(2학기)국어"]);
  assert.equal(merged.creative.length, 1);
  assert.equal(merged.behavior.length, 1);
  assert.equal(merged.reading.length, 1);
  assert.equal(merged.attendance.length, 1);
  assert.ok(recordCount(merged) >= 5);

  const mergedRules = runRules(merged);
  assert.ok(mergedRules.some((x) => x.category === "영역 간 중복 문장"));
  assert.ok(mergedRules.some((x) => x.category === "질병명"));
  assert.ok(!JSON.stringify(merged).includes("홍길동"));
  assert.ok(!JSON.stringify(merged).includes("2025000111"));
}

// 7) 앱 자체 단일 학생 엑셀(recordToWorkbook) 회귀 검증 & 비표준 엑셀 개인정보 열 제거 검증
{
  const singleRec = {
    creative: [{ grade: 2, area: "자율활동", hours: 20, hope: null, text: "학급 자치 활동에 성실히 참여함." }],
    grades: [],
    seteuk: [{ grade: 2, kind: "일반", subject: "수학", text: "함수의 극한 개념을 탐구함." }],
    behavior: [{ grade: 2, text: "배려심이 깊고 책임감이 강함." }],
    attendance: [],
    reading: [],
  };
  const appWb = recordToWorkbook(MockXLSX, singleRec);
  const res = workbookToEntries(MockXLSX, appWb, "xlsx");
  assert.equal(res.mode, "single");
  assert.equal(res.record.seteuk.length, 1);
  assert.equal(res.record.seteuk[0].subject, "수학");

  // 비표준 엑셀에 성명·학생개인번호 열이 있어도 fallback 텍스트에서 제거되어야 함
  const customWb = MockXLSX.utils.book_new();
  MockXLSX.utils.book_append_sheet(customWb, MockXLSX.utils.aoa_to_sheet([
    ["학생개인번호", "성명", "메모"],
    ["2025000777", "비밀학생", "진로 탐색 활동 기록을 정리함."],
  ]), "메모시트");
  const customRes = workbookToEntries(MockXLSX, customWb, "xlsx");
  assert.equal(customRes.mode, "single");
  assert.ok(!customRes.record.rawText.includes("비밀학생"));
  assert.ok(!customRes.record.rawText.includes("2025000777"));
  assert.ok(customRes.record.rawText.includes("진로 탐색 활동"));
}

console.log("inspect-batch test: PASS");
