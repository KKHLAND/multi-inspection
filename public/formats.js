// 생기부 추출 데이터 ↔ 파일 형식(MD · JSON · 엑셀) 변환 (브라우저/Node 공용 ESM)
// - PDF에서 추출한 데이터를 MD·JSON·XLSX로 저장하고, 같은 형식으로 다시 불러올 수 있다.
// - 이 앱 형식이 아닌 MD·JSON·엑셀·CSV는 '자유 텍스트'로 읽어 AI 전송 텍스트로 쓴다.
// - 어떤 형식으로 들어오든 개인정보 패턴 마스킹(scrub)을 한 번 더 적용한다.
import { scrub } from "./parser.js";
import { formatNeisStudentNumber } from "./student-id.js";

export const FORMAT_ID = "saenggibu-record";
const AREAS = ["자율활동", "동아리활동", "진로활동"];

// ---------- 공통 ----------
const num = (v) => {
  if (v == null || v === "" || v === "-") return null;
  const n = Number(String(v).replace(/[^\d.\-]/g, ""));
  return Number.isFinite(n) && String(v).trim() !== "" ? n : null;
};
const str = (v) => (v == null ? "" : String(v)).trim();
const opt = (v) => { const s = str(v); return s && s !== "-" ? s : null; };

export function emptyRecord(source = "text") {
  return { creative: [], grades: [], seteuk: [], behavior: [], attendance: [], reading: [], meta: { pages: 0, masked: 0, warnings: [], source } };
}

// 임의의 객체를 앱 레코드 형태로 정리하고 텍스트를 마스킹한다
export function normalizeRecord(obj, source) {
  const stats = { masked: 0 };
  const S = (t) => scrub(str(t), stats);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const r = {
    creative: arr(obj.creative).map((c) => ({
      grade: num(c.grade) ?? 0,
      area: AREAS.find((a) => str(c.area).replace(/\s/g, "") === a) || str(c.area) || "자율활동",
      hours: num(c.hours),
      hope: opt(c.hope) ? S(c.hope) : null,
      text: S(c.text),
    })),
    grades: arr(obj.grades).map((g) => {
      const row = { grade: num(g.grade) ?? 0, semester: num(g.semester), kind: str(g.kind) || "일반", group: str(g.group), subject: str(g.subject), credits: num(g.credits) ?? 0 };
      for (const k of ["score", "avg", "sd", "students", "rank"]) { const v = num(g[k]); if (v != null) row[k] = v; }
      if (opt(g.achievement)) row.achievement = str(g.achievement);
      if (opt(g.distribution)) row.distribution = str(g.distribution);
      return row;
    }).filter((g) => g.subject || g.group),
    seteuk: arr(obj.seteuk).map((s) => ({ grade: num(s.grade) ?? 0, kind: str(s.kind) || "일반", subject: str(s.subject) || "개인별 세특", text: S(s.text) })).filter((s) => s.text),
    behavior: arr(obj.behavior).map((b) => ({ grade: num(b.grade) ?? 0, text: S(b.text) })).filter((b) => b.text),
    attendance: arr(obj.attendance).map((b) => ({ grade: num(b.grade) ?? 0, text: S(b.text) })).filter((b) => b.text),
    reading: arr(obj.reading).map((b) => ({ grade: num(b.grade) ?? 0, text: S(b.text) })).filter((b) => b.text),
  };
  r.meta = { pages: num(obj.meta?.pages) ?? 0, masked: stats.masked, warnings: [], source };
  return r;
}

export function recordCount(r) {
  return r.creative.length + r.grades.length + r.seteuk.length + r.behavior.length + (r.attendance?.length || 0) + (r.reading?.length || 0);
}

// 두 레코드를 병합한다 (같은 학생 번호의 나이스 엑셀 여러 시트/파일 통합용, 완전 중복 항목 제외)
export function mergeRecords(base, incoming) {
  const pushUnique = (arr, item, keyFn) => {
    const k = keyFn(item);
    if (!arr.some((x) => keyFn(x) === k)) arr.push(item);
  };
  const addDup = (dup) => {
    base.meta.duplicateRows ||= [];
    if (!base.meta.duplicateRows.some((d) => d.area === dup.area && d.grade === dup.grade && d.subject === dup.subject && d.semester === dup.semester)) {
      base.meta.duplicateRows.push(dup);
    }
  };
  for (const c of incoming.creative || []) {
    if (!c.missing && base.creative.some((x) => !x.missing && x.grade === c.grade && x.area === c.area && x.text && c.text)) {
      addDup({ area: c.area, grade: c.grade, subject: "", semester: null });
    }
    pushUnique(base.creative, { ...c }, (x) => `${x.grade}|${x.area}|${x.missing ? "M" : x.text}`);
  }
  for (const g of incoming.grades || []) {
    pushUnique(base.grades, { ...g }, (x) => `${x.grade}|${x.semester ?? ""}|${x.subject}|${x.credits}`);
  }
  for (const s of incoming.seteuk || []) {
    const item = { ...s };
    const cleanSubj = (v) => String(v || "").replace(/^\(\d학기\)/, "");
    const sameKey = base.seteuk.find((x) => !x.missing && !item.missing && x.grade === item.grade && cleanSubj(x.subject) === cleanSubj(item.subject) && (x.semester ?? null) === (item.semester ?? null));
    if (sameKey) {
      addDup({ area: "세부능력및특기사항", grade: item.grade, subject: cleanSubj(item.subject), semester: item.semester ?? null });
      if (sameKey.text === item.text) continue;
    }
    const sameText = base.seteuk.some((x) => x.grade === item.grade && x.text === item.text && !!x.missing === !!item.missing && cleanSubj(x.subject) === cleanSubj(item.subject));
    if (sameText) continue;
    // 같은 학년·과목에 다른 학기 세특이 합쳐지면 (n학기) 표기를 붙여 원문 보기 시 구분한다
    const existingSameSubj = base.seteuk.find((x) => x.grade === item.grade && x.subject === item.subject && x.semester && item.semester && x.semester !== item.semester);
    if (existingSameSubj) {
      if (!/^\(\d학기\)/.test(existingSameSubj.subject)) existingSameSubj.subject = `(${existingSameSubj.semester}학기)${existingSameSubj.subject}`;
      if (!/^\(\d학기\)/.test(item.subject)) item.subject = `(${item.semester}학기)${item.subject}`;
    }
    base.seteuk.push(item);
  }
  for (const b of incoming.behavior || []) {
    if (!b.missing && base.behavior.some((x) => !x.missing && x.grade === b.grade && x.text && b.text)) {
      addDup({ area: "행동특성및종합의견", grade: b.grade, subject: "", semester: null });
    }
    pushUnique(base.behavior, { ...b }, (x) => `${x.grade}|${x.missing ? "M" : x.text}`);
  }
  for (const a of incoming.attendance || []) {
    pushUnique(base.attendance, { ...a }, (x) => `${x.grade}|${x.missing ? "M" : x.text}`);
  }
  for (const rd of incoming.reading || []) {
    pushUnique(base.reading, { ...rd }, (x) => `${x.grade}|${x.missing ? "M" : x.text}`);
  }
  base.meta.masked = (base.meta.masked || 0) + (incoming.meta?.masked || 0);
  if (incoming.meta?.duplicateRows?.length) {
    for (const d of incoming.meta.duplicateRows) addDup(d);
  }
  if (incoming.meta?.years?.length) {
    base.meta.years ||= [];
    for (const y of incoming.meta.years) if (!base.meta.years.includes(y)) base.meta.years.push(y);
  }
  for (const w of incoming.meta?.warnings || []) {
    if (!base.meta.warnings.includes(w)) base.meta.warnings.push(w);
  }
  return base;
}

// 구조를 알 수 없는 텍스트 → 영역 없이 전송 텍스트만 가진 레코드
export function textRecord(text, source) {
  const stats = { masked: 0 };
  const r = emptyRecord(source);
  r.rawText = scrub(str(text), stats);
  r.meta.masked = stats.masked;
  r.meta.warnings.push("이 앱 형식이 아닌 파일이라 6개 영역으로 나누지 못했습니다. 파일 내용을 그대로 AI 전송 텍스트로 사용합니다. 개인정보 영역 필터링이 적용되지 않으니 전송 전에 꼭 확인하세요.");
  return r;
}

// ---------- JSON ----------
export function recordToJSON(r) {
  const { creative, grades, seteuk, behavior } = r;
  const extra = {};
  if (r.attendance?.length) extra.attendance = r.attendance;
  if (r.reading?.length) extra.reading = r.reading;
  return JSON.stringify({ format: FORMAT_ID, version: 1, exportedAt: new Date().toISOString().slice(0, 10), creative, grades, seteuk, behavior, ...extra, meta: { pages: r.meta?.pages ?? 0 } }, null, 2);
}

export function jsonToRecord(text, source = "json") {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error("JSON 형식이 올바르지 않습니다: " + e.message); }
  const looksLikeRecord = obj && typeof obj === "object" && !Array.isArray(obj) && ["creative", "grades", "seteuk", "behavior"].some((k) => Array.isArray(obj[k]));
  if (looksLikeRecord) {
    const r = normalizeRecord(obj, source);
    if (recordCount(r)) return r;
  }
  return textRecord(JSON.stringify(obj, null, 2), source);
}

// ---------- Markdown ----------
const GRADE_COLS = ["학년", "학기", "구분", "교과", "과목", "학점", "원점수", "평균", "표준편차", "성취도", "수강자수", "등급", "성취도분포"];
const GRADE_KEYS = ["grade", "semester", "kind", "group", "subject", "credits", "score", "avg", "sd", "achievement", "students", "rank", "distribution"];
const H = { creative: "창의적 체험활동상황", grades: "교과 성적", seteuk: "세부능력 및 특기사항", behavior: "행동특성 및 종합의견" };
const cell = (v) => (v == null || v === "" ? "-" : String(v).replace(/\|/g, "\\|").replace(/\n/g, " "));
const oneLine = (t) => str(t).replace(/\r?\n+/g, " ");

export function recordToMarkdown(r) {
  const out = ["# 학교생활기록부 추출 데이터", "", "> 생기부 점검 Lab 형식입니다. `##` 영역 제목과 `###` 항목 제목을 유지하면 수정한 뒤 다시 불러올 수 있습니다.", ""];
  out.push(`## ${H.creative}`, "");
  for (const c of r.creative) {
    out.push(`### ${c.grade}학년 ${c.area}${c.hours != null ? ` (${c.hours}시간)` : ""}`);
    if (c.hope) out.push(`- 희망분야: ${oneLine(c.hope)}`);
    out.push("", oneLine(c.text) || "(기록 없음)", "");
  }
  out.push(`## ${H.grades}`, "");
  out.push(`| ${GRADE_COLS.join(" | ")} |`, `|${GRADE_COLS.map(() => "---").join("|")}|`);
  for (const g of r.grades) out.push(`| ${GRADE_KEYS.map((k) => cell(g[k])).join(" | ")} |`);
  out.push("", `## ${H.seteuk}`, "");
  for (const s of r.seteuk) out.push(`### ${s.grade}학년 ${s.subject}${s.kind && s.kind !== "일반" ? ` [${s.kind}]` : ""}`, "", oneLine(s.text), "");
  out.push(`## ${H.behavior}`, "");
  for (const b of r.behavior) out.push(`### ${b.grade}학년`, "", oneLine(b.text), "");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function splitRow(line) {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && t[i + 1] === "|") { cur += "|"; i++; }
    else if (t[i] === "|") { cells.push(cur.trim()); cur = ""; }
    else cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

function sectionOf(title) {
  const t = title.replace(/\s/g, "");
  if (/창의적체험활동|창체/.test(t)) return "creative";
  if (/교과성적|교과학습|성적/.test(t) && !/세부/.test(t)) return "grades";
  if (/세부능력|세특/.test(t)) return "seteuk";
  if (/행동특성|행특|종합의견/.test(t)) return "behavior";
  return null;
}

export function markdownToRecord(md, source = "md") {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const obj = { creative: [], grades: [], seteuk: [], behavior: [] };
  let sec = null, item = null, found = false;
  const finish = () => {
    if (!item) return;
    item.text = item.buf.join(" ").replace(/\s+/g, " ").replace(/^\(기록 없음\)$/, "").trim();
    delete item.buf;
    obj[item.sec].push(item);
    delete item.sec;
    item = null;
  };
  let header = null;
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^##\s+(.+)$/)) && !line.startsWith("###")) {
      finish(); header = null;
      sec = sectionOf(m[1]);
      if (sec) found = true;
      continue;
    }
    if (!sec) continue;
    if ((m = line.match(/^###\s+(.+)$/))) {
      finish();
      const t = m[1].trim();
      const g = num((t.match(/(\d)\s*학년/) || [])[1]) ?? 0;
      if (sec === "creative") {
        const area = AREAS.find((a) => t.replace(/\s/g, "").includes(a)) || "자율활동";
        const hours = num((t.match(/(\d+)\s*시간/) || [])[1]);
        item = { sec, grade: g, area, hours, hope: null, buf: [] };
      } else if (sec === "seteuk") {
        const kind = (t.match(/\[(.+?)\]\s*$/) || [])[1] || "일반";
        const subject = t.replace(/^\d\s*학년\s*/, "").replace(/\s*\[.+?\]\s*$/, "").trim() || "개인별 세특";
        item = { sec, grade: g, kind, subject, buf: [] };
      } else if (sec === "behavior") {
        item = { sec, grade: g, buf: [] };
      }
      continue;
    }
    if (sec === "grades") {
      if (!line.startsWith("|")) continue;
      const cells = splitRow(line);
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!header) { header = cells; continue; }
      const row = {};
      header.forEach((h, i) => {
        const k = GRADE_KEYS[GRADE_COLS.indexOf(h.replace(/\s/g, ""))];
        if (k) row[k] = cells[i] === "-" ? "" : cells[i];
      });
      obj.grades.push(row);
      continue;
    }
    if (!item || !line || line.startsWith(">")) continue;
    if (sec === "creative" && (m = line.match(/^[-*]\s*희망\s*분야\s*[:：]\s*(.*)$/))) { item.hope = m[1].trim() || null; continue; }
    item.buf.push(line);
  }
  finish();
  if (found) {
    const r = normalizeRecord(obj, source);
    if (recordCount(r)) return r;
  }
  return textRecord(md, source);
}

// ---------- 엑셀 (SheetJS 라이브러리를 인자로 받는다) ----------
const SHEETS = {
  creative: { name: "창체", cols: ["학년", "영역", "시간", "희망분야", "내용"], keys: ["grade", "area", "hours", "hope", "text"] },
  grades: { name: "교과성적", cols: GRADE_COLS, keys: GRADE_KEYS },
  seteuk: { name: "세특", cols: ["학년", "구분", "과목", "내용"], keys: ["grade", "kind", "subject", "text"] },
  behavior: { name: "행특", cols: ["학년", "내용"], keys: ["grade", "text"] },
};

export function recordToWorkbook(XLSX, r) {
  const wb = XLSX.utils.book_new();
  for (const [k, def] of Object.entries(SHEETS)) {
    const rows = [def.cols, ...r[k].map((x) => def.keys.map((kk) => x[kk] ?? ""))];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = def.cols.map((c) => ({ wch: c === "내용" ? 90 : c === "성취도분포" ? 24 : c === "과목" || c === "교과" ? 18 : 9 }));
    XLSX.utils.book_append_sheet(wb, ws, def.name);
  }
  return wb;
}

function sheetKind(name, headerRow) {
  const n = name.replace(/\s/g, "");
  const hdr = headerRow.map((c) => str(c).replace(/\s/g, ""));
  for (const [k, def] of Object.entries(SHEETS)) if (n === def.name) return k;
  if (hdr.includes("영역") && hdr.includes("내용")) return "creative";
  if (hdr.includes("과목") && (hdr.includes("학점") || hdr.includes("등급") || hdr.includes("원점수"))) return "grades";
  if (hdr.includes("과목") && hdr.includes("내용")) return "seteuk";
  if (hdr.length <= 3 && hdr.includes("학년") && hdr.includes("내용")) return "behavior";
  return sectionOf(name);
}

export function workbookToRecord(XLSX, wb, source = "xlsx") {
  const obj = { creative: [], grades: [], seteuk: [], behavior: [] };
  const free = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "" }).filter((row) => row.some((c) => str(c)));
    if (!rows.length) continue;
    const kind = sheetKind(name, rows[0]);
    const def = kind && SHEETS[kind];
    const hdr = rows[0].map((c) => str(c).replace(/\s/g, ""));
    const idx = def ? def.cols.map((c) => hdr.indexOf(c.replace(/\s/g, ""))) : [];
    if (def && idx.filter((i) => i >= 0).length >= Math.min(2, def.cols.length)) {
      for (const row of rows.slice(1)) {
        const o = {};
        def.keys.forEach((k, j) => { if (idx[j] >= 0) o[k] = row[idx[j]]; });
        obj[kind].push(o);
      }
    } else {
      const piiIdx = new Set(rows[0].map((c, i) => (isPiiHeader(normHdr(c)) ? i : -1)).filter((i) => i >= 0));
      const safeRows = piiIdx.size ? rows.map((row) => row.filter((_, i) => !piiIdx.has(i))) : rows;
      free.push(`## ${name}\n` + safeRows.map((row) => row.map(str).join(" | ")).join("\n"));
    }
  }
  const r = normalizeRecord(obj, source);
  if (recordCount(r)) {
    if (free.length) r.extraText = scrub(free.join("\n\n"));
    return r;
  }
  return textRecord(free.join("\n\n"), source);
}

// ---------- 나이스(NEIS) 일괄 업로드 엑셀/CSV 파서 (다중 학생 · 개인정보 열 완전 제외) ----------
const normHdr = (v) => String(v ?? "").replace(/[\s\r\n·ㆍ・()\[\]]/g, "").toLowerCase();

// 절대 읽거나 화면·AI에 노출하지 않을 개인정보·메타 열
const PII_HDR_RE = /^(?:학생개인번호|개인번호|나이스번호|neis번호|학생고유번호|성명|이름|학생명|학생성명|성명한글|한글성명|영문성명|주민등록번호|주민번호|생년월일|성별|연락처|전화번호|휴대전화|이메일|주소|학적변동구분|학적변동|학적상태|학적구분|변동구분|담당교사|교사명|담임|담임교사|작성자|입력자|학교명|학교코드)$/;
const isPiiHeader = (h) => PII_HDR_RE.test(h);

function detectNeisContentCol(h, sheetNorm) {
  if (/^개인별세부능력(?:및)?특기사항$|^개인별세특$/.test(h)) return { type: "seteuk", personal: true };
  if (/^(?:과목별)?세부능력(?:및)?특기사항$|^세부능력$|^세특(?:내용)?$|^과세특(?:내용)?$|^과목(?:별)?세특(?:내용)?$|^교과세특(?:내용)?$/.test(h)) {
    return { type: "seteuk", personal: /개인별/.test(sheetNorm) && !/과세특|과목|교과/.test(h) };
  }
  if (/^영재(?:및)?발명교육기록사항$|^영재교육기록사항$|^발명교육기록사항$|^영재발명기록사항$/.test(h)) return { type: "gifted" };
  if (/^자율(?:자치)?활동(?:특기사항|내용)?$|^자율(?:특기사항|내용)?$/.test(h)) return { type: "creative", area: "자율활동" };
  if (/^동아리활동(?:특기사항|내용)?$|^동아리(?:특기사항|내용)?$/.test(h)) return { type: "creative", area: "동아리활동" };
  if (/^진로활동(?:특기사항|내용)?$|^진로(?:특기사항|내용)?$/.test(h)) return { type: "creative", area: "진로활동" };
  if (/^(?:창의적체험활동|창체)(?:특기사항|내용)?$/.test(h)) return { type: "creative", area: null };
  if (/^행동특성(?:및)?종합의견$|^행동특성(?:내용)?$|^종합의견(?:내용)?$|^행특(?:내용)?$/.test(h)) return { type: "behavior" };
  if (/^독서활동(?:상황|내용)?$|^독서(?:기록|목록)?$|^도서명(?:저자)?$/.test(h)) return { type: "reading" };
  if (/^출결(?:상황)?(?:특기사항|내용)?$/.test(h)) return { type: "attendance" };
  if (/^(?:특기사항|활동내용|기록사항|기록|본문|결과물|내용)$/.test(h)) {
    if (/개인별/.test(sheetNorm) && /세부능력|세특/.test(sheetNorm)) return { type: "seteuk", personal: true };
    if (/세부능력|세특|과세특/.test(sheetNorm)) return { type: "seteuk", personal: false };
    if (/자율/.test(sheetNorm)) return { type: "creative", area: "자율활동" };
    if (/동아리/.test(sheetNorm)) return { type: "creative", area: "동아리활동" };
    if (/진로/.test(sheetNorm)) return { type: "creative", area: "진로활동" };
    if (/창의적체험|창체/.test(sheetNorm)) return { type: "creative", area: null };
    if (/행동특성|행특|종합의견/.test(sheetNorm)) return { type: "behavior" };
    if (/독서/.test(sheetNorm)) return { type: "reading" };
    if (/출결/.test(sheetNorm)) return { type: "attendance" };
    return { type: "generic" };
  }
  return null;
}

function analyzeNeisHeader(sheetName, rows) {
  const sheetNorm = normHdr(sheetName);
  const maxScan = Math.min(15, rows.length);
  for (let rIdx = 0; rIdx < maxScan; rIdx++) {
    const hdrs = rows[rIdx].map(normHdr);
    const cols = {
      year: -1, grade: -1, semester: -1, subject: -1, kind: -1, area: -1, hours: -1, hope: -1,
      classNum: -1, classNo: -1, studentNo: -1, studentId: -1,
      nameCol: -1, statusCol: -1,
      contents: [], piiCols: [],
    };
    let hasRosterSignal = false;
    hdrs.forEach((h, i) => {
      if (!h) return;
      if (isPiiHeader(h)) {
        cols.piiCols.push(i);
        if (/^(?:학생개인번호|개인번호|성명|이름|학생명|학생성명)$/.test(h)) hasRosterSignal = true;
        // 성명 열은 본문 속 성명 마스킹에만 임시 사용한 뒤 즉시 폐기한다
        if (/^(?:성명|이름|학생명|학생성명|성명한글|한글성명)$/.test(h) && cols.nameCol < 0) cols.nameCol = i;
        // 학적변동구분은 미입력(빈칸) 판별 시 전출·자퇴 행 제외에만 임시 사용하고 저장하지 않는다
        if (/^(?:학적변동구분|학적변동|학적상태|학적구분|변동구분)$/.test(h) && cols.statusCol < 0) cols.statusCol = i;
        return;
      }
      if (/^학년도$/.test(h)) { cols.year = i; return; }
      if (/^(?:학년|소속학년)$/.test(h)) { cols.grade = i; return; }
      if (/^학기$/.test(h)) { cols.semester = i; return; }
      if (/^(?:과목|과목명|교과목|교과목명)$/.test(h)) { cols.subject = i; return; }
      if (/^(?:구분|과목구분|이수구분)$/.test(h)) { cols.kind = i; return; }
      if (/^(?:영역|활동영역|체험활동영역|과목또는영역)$/.test(h)) { cols.area = i; return; }
      if (/^(?:이수시간|시간|활동시간)$/.test(h)) { cols.hours = i; return; }
      if (/^(?:희망분야|진로희망|진로희망분야)$/.test(h)) { cols.hope = i; return; }
      if (/^(?:반\/번호|반번호|반-번호|학급\/번호|학급번호|학년\/반\/번호|학년반번호|학년-반-번호)$/.test(h)) {
        cols.classNum = i; hasRosterSignal = true; return;
      }
      if (/^(?:반|학급|소속반)$/.test(h)) { cols.classNo = i; hasRosterSignal = true; return; }
      if (/^(?:번호|출석번호|학생번호)$/.test(h)) { cols.studentNo = i; hasRosterSignal = true; return; }
      if (/^학번$/.test(h)) { cols.studentId = i; hasRosterSignal = true; return; }
      const content = detectNeisContentCol(h, sheetNorm);
      if (content) cols.contents.push({ idx: i, ...content });
    });

    // generic 내용/특기사항 열은 영역/과목 열이 있을 때만 확정
    cols.contents = cols.contents.map((c) => {
      if (c.type !== "generic") return c;
      if (cols.area >= 0) return { ...c, type: "creative", area: null };
      if (cols.subject >= 0) return { ...c, type: "seteuk" };
      return null;
    }).filter(Boolean);

    const hasNumericIdCol = cols.classNum >= 0 || cols.studentNo >= 0 || cols.studentId >= 0;
    if ((hasRosterSignal || hasNumericIdCol) && cols.contents.length > 0) {
      return { headerIdx: rIdx, cols, sheetNorm };
    }
  }
  return null;
}

function resolveCreativeArea(raw, fallback) {
  const s = str(raw).replace(/[\s·ㆍ・]/g, "");
  if (/자율/.test(s)) return "자율활동";
  if (/동아리/.test(s)) return "동아리활동";
  if (/진로/.test(s)) return "진로활동";
  return fallback || "자율활동";
}

const escRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const INACTIVE_STATUS_RE = /전출|자퇴|퇴학|휴학|유예|면제|제적/;

// 본문에 명단 속 학생 성명이 실수로 들어갔으면 ○로 가린다 (3글자 이상은 전체 명단, 2글자는 해당 학생만 대조)
function maskRosterNames(text, rowName, longNames) {
  if (!text) return { text, count: 0 };
  const targets = [];
  if (rowName && rowName.length === 2) targets.push(rowName);
  for (const n of longNames) targets.push(n);
  if (!targets.length) return { text, count: 0 };
  let out = text;
  let count = 0;
  for (const name of targets) {
    const re = new RegExp(escRegex(name), "g");
    out = out.replace(re, (m) => {
      count++;
      return "○".repeat(Math.min(3, m.length));
    });
  }
  return { text: out, count };
}

// 나이스 일괄 업로드 엑셀/CSV인지 판별하고, 맞으면 학생 번호별 레코드 배열로 변환한다.
// 개인정보 보호: 성명 열은 본문 속 성명 혼입을 ○로 가리는 데만 임시 사용한 뒤 즉시 폐기하며,
// 학생개인번호·학적변동구분 등 개인정보 열은 절대 저장·노출하지 않는다.
export function parseNeisWorkbook(XLSX, wb, source = "neis-xlsx") {
  const byLabel = new Map();
  const anonymous = [];
  let matchedSheets = 0;
  let skippedEmpty = 0;
  let missingCount = 0;
  let piiColumnsDropped = 0;
  let inlineNameMasked = 0;
  const sheetKinds = new Set();

  for (const name of wb.SheetNames) {
    const rawRows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "" });
    const rows = rawRows.filter((row) => Array.isArray(row) && row.some((c) => str(c)));
    if (rows.length < 2) continue;

    const spec = analyzeNeisHeader(name, rows);
    if (!spec) continue;
    matchedSheets++;
    const { headerIdx, cols, sheetNorm } = spec;
    piiColumnsDropped += cols.piiCols.length;
    const dataRows = rows.slice(headerIdx + 1);

    // 본문 속 학생 성명 마스킹용 임시 명단(3글자 이상만 전체 대조, 함수 종료 시 폐기)
    const longNames = cols.nameCol >= 0
      ? [...new Set(dataRows.map((row) => str(row[cols.nameCol])).filter((nm) => nm.length >= 3))].sort((a, b) => b.length - a.length)
      : [];

    // 시트 전체가 단일 학년·단일 과목이면, 번호·메타가 비어 있는 보충 행(예: 행 끝에 내용만 붙여넣은 경우)에도 기본 학년·과목을 이어받는다
    const gradeVals = new Set();
    const subjectVals = new Set();
    if (cols.grade >= 0) {
      for (const row of dataRows) {
        const g = num(row[cols.grade]);
        if (g != null && g >= 1 && g <= 6) gradeVals.add(g);
      }
    }
    if (cols.subject >= 0) {
      for (const row of dataRows) {
        const s = str(row[cols.subject]);
        if (s) subjectVals.add(s);
      }
    }
    const defaultGrade = gradeVals.size === 1 ? [...gradeVals][0] : 0;
    const defaultSubject = subjectVals.size === 1 ? [...subjectVals][0] : "";

    // 학년 열이 없을 때 4~5자리 학번(예: 20106 → 2학년, 2106 → 2학년)에서 학년을 추정한다
    const inferGradeFromId = (label) => {
      const m5 = String(label || "").match(/^([1-3])(?:0[1-9]|1\d|20)(?:0[1-9]|[1-4]\d)$/);
      if (m5) return Number(m5[1]);
      const m4 = String(label || "").match(/^([1-3])[1-9](?:0[1-9]|[1-4]\d)$/);
      return m4 ? Number(m4[1]) : 0;
    };

    for (const row of dataRows) {
      const stats = { masked: 0 };
      const rowName = cols.nameCol >= 0 ? str(row[cols.nameCol]) : "";
      const rowStatus = cols.statusCol >= 0 ? str(row[cols.statusCol]) : "";
      const rowYear = cols.year >= 0 ? str(row[cols.year]).replace(/[^\d]/g, "") : "";
      const rowSem = cols.semester >= 0 ? num(row[cols.semester]) : null;
      const rowSubj = cols.subject >= 0 ? str(row[cols.subject]) : "";
      const rowKind = cols.kind >= 0 ? (str(row[cols.kind]) || "일반") : "일반";
      const rowHours = cols.hours >= 0 ? num(row[cols.hours]) : null;
      const rowHope = cols.hope >= 0 ? opt(row[cols.hope]) : null;
      const rowArea = cols.area >= 0 ? str(row[cols.area]) : "";

      // 학생 번호는 오직 학년·반/번호·반·번호·학번 열에서만 숫자로 추출 (성명·학생개인번호 미참조)
      const rawLabel = formatNeisStudentNumber({
        grade: cols.grade >= 0 ? row[cols.grade] : "",
        classNum: cols.classNum >= 0 ? row[cols.classNum] : "",
        classNo: cols.classNo >= 0 ? row[cols.classNo] : "",
        studentNo: cols.studentNo >= 0 ? row[cols.studentNo] : "",
        studentId: cols.studentId >= 0 ? row[cols.studentId] : "",
      });
      const rowGrade = cols.grade >= 0 ? (num(row[cols.grade]) ?? defaultGrade) : (defaultGrade || inferGradeFromId(rawLabel));

      const rec = emptyRecord(source);
      if (rowYear && rowYear.length === 4) rec.meta.years = [rowYear];
      let hasContent = false;

      for (const c of cols.contents) {
        const rawCell = String(row[c.idx] ?? "").replace(/_x000D_/g, "");
        const trimmed = rawCell.trim();
        if (!trimmed) continue;
        hasContent = true;
        const hasEdgeSpace = rawCell !== trimmed;
        const maskedByName = maskRosterNames(trimmed, rowName, longNames);
        const text = scrub(maskedByName.text, stats);
        if (maskedByName.count > 0) {
          stats.masked += maskedByName.count;
          inlineNameMasked += maskedByName.count;
        }
        const extra = {};
        if (maskedByName.count > 0) extra.piiMasked = maskedByName.count;
        if (hasEdgeSpace) extra.hasEdgeSpace = true;

        if (c.type === "seteuk") {
          const subject = rowSubj || defaultSubject || (c.personal ? "개인별 세특" : "과목 세특");
          const item = { grade: rowGrade, kind: rowKind, subject, text, ...extra };
          if (rowSem != null) item.semester = rowSem;
          rec.seteuk.push(item);
          sheetKinds.add("세특");
        } else if (c.type === "gifted") {
          const baseSubj = rowSubj || defaultSubject;
          const subject = baseSubj ? `${baseSubj} (영재·발명교육)` : "영재·발명교육";
          const item = { grade: rowGrade, kind: "영재·발명", subject, text, ...extra };
          if (rowSem != null) item.semester = rowSem;
          rec.seteuk.push(item);
          sheetKinds.add("세특");
        } else if (c.type === "creative") {
          const area = resolveCreativeArea(rowArea, c.area);
          const hopeClean = rowHope ? scrub(maskRosterNames(rowHope, rowName, longNames).text, stats) : null;
          rec.creative.push({ grade: rowGrade, area, hours: rowHours, hope: hopeClean, text, ...extra });
          sheetKinds.add(area);
        } else if (c.type === "behavior") {
          rec.behavior.push({ grade: rowGrade, text, ...extra });
          sheetKinds.add("행특");
        } else if (c.type === "reading") {
          const prefix = rowArea && !/^(?:공통|전체)$/.test(rowArea) ? `${rowArea}: ` : "";
          rec.reading.push({ grade: rowGrade, text: `${prefix}${text}`, ...extra });
          sheetKinds.add("독서");
        } else if (c.type === "attendance") {
          rec.attendance.push({ grade: rowGrade, text, ...extra });
          sheetKinds.add("출결");
        }
      }

      if (!hasContent) {
        // 재학 중(또는 학적상태 미기재)이며 학생 번호가 있는 행의 미입력은 확인 항목으로 포함, 전출·자퇴·빈 행은 건너뜀
        const primary = cols.contents.find((c) => c.type !== "gifted") || cols.contents[0];
        if (rawLabel && primary && !INACTIVE_STATUS_RE.test(rowStatus) && ["seteuk", "creative", "behavior"].includes(primary.type)) {
          missingCount++;
          if (primary.type === "seteuk") {
            const subject = rowSubj || defaultSubject || (primary.personal ? "개인별 세특" : "과목 세특");
            const item = { grade: rowGrade, kind: rowKind, subject, text: "", missing: true };
            if (rowSem != null) item.semester = rowSem;
            rec.seteuk.push(item);
            sheetKinds.add("세특");
          } else if (primary.type === "creative") {
            const area = resolveCreativeArea(rowArea, primary.area);
            rec.creative.push({ grade: rowGrade, area, hours: rowHours, hope: null, text: "", missing: true });
            sheetKinds.add(area);
          } else if (primary.type === "behavior") {
            rec.behavior.push({ grade: rowGrade, text: "", missing: true });
            sheetKinds.add("행특");
          }
        } else {
          skippedEmpty++;
          continue;
        }
      }
      rec.meta.masked = stats.masked;

      if (!rawLabel) {
        anonymous.push({ rawLabel: "", noNumber: true, record: rec });
      } else if (byLabel.has(rawLabel)) {
        mergeRecords(byLabel.get(rawLabel).record, rec);
      } else {
        byLabel.set(rawLabel, { rawLabel, noNumber: false, record: rec });
      }
    }
  }

  if (!matchedSheets) return null;
  return {
    mode: "neis",
    students: [...byLabel.values(), ...anonymous],
    skippedEmpty,
    missingCount,
    inlineNameMasked,
    piiColumnsDropped,
    sheetKinds: [...sheetKinds],
  };
}

// 엑셀/CSV 통합 진입점: 나이스 다중 학생 형식이면 mode:"neis", 아니면 기존 단일 학생 mode:"single" 반환
export function workbookToEntries(XLSX, wb, kind = "xlsx") {
  const neisSource = kind === "csv" ? "neis-csv" : "neis-xlsx";
  const neis = parseNeisWorkbook(XLSX, wb, neisSource);
  if (neis) return neis;
  return { mode: "single", record: workbookToRecord(XLSX, wb, kind) };
}
