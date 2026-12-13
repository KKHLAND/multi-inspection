// 다중 업로드 파일명 → 안전한 숫자 학생 식별자 변환 (브라우저/Node 공용 ESM)
// 개인정보 보호 원칙:
// - 파일명은 숫자(예: 1.pdf, 03.pdf, 20301.pdf, 2-3-01.pdf)로 지정하도록 안내한다.
// - 파일명에 이름 등 문자가 섞여 있어도 화면·결과·엑셀·AI 요청에 절대 노출하지 않는다.
//   숫자가 있으면 숫자 부분만 추출해 쓰고, 숫자가 전혀 없으면 익명 번호('미지정 #1')를 부여한다.

// 확장자 제거
export function stripExt(filename) {
  return String(filename || "").trim().replace(/\.[^.]+$/, "").trim();
}

// 숫자 라벨 정규화 (예: "01" → "1번", "20305" → "20305", "2-03" → "2-03")
export function formatNumberLabel(raw) {
  const s = String(raw || "").trim().replace(/번$/, "").trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    // 1~99번은 출석번호 형태로 "1번", 3자리 이상(101, 20301 등)은 학번 그대로 표기
    return s.length <= 2 ? `${n}번` : s;
  }
  if (/^\d+(?:[-_]\d+)+$/.test(s)) {
    return s.replace(/_/g, "-");
  }
  return "";
}

// 자연 숫자 정렬 키 추출 (예: "2-10" → [0, 2, 10], "3번" → [0, 3], "미지정 #1" → [1, 1])
export function sortKeyOf(label) {
  const s = String(label || "");
  if (s.startsWith("미지정")) {
    const n = Number((s.match(/\d+/) || [0])[0]);
    return [1, n];
  }
  const nums = (s.match(/\d+/g) || []).map(Number);
  return [0, ...nums];
}

export function compareStudentLabels(a, b) {
  const ka = sortKeyOf(a);
  const kb = sortKeyOf(b);
  const len = Math.max(ka.length, kb.length);
  for (let i = 0; i < len; i++) {
    const va = ka[i] ?? -1;
    const vb = kb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return String(a).localeCompare(String(b), "ko");
}

// 단일 파일명에서 안전한 학생 식별 정보 생성 (원본 파일명 문자열은 반환하지 않음)
// existingLabels: 이미 사용 중인 label 집합(Set<string>)
export function resolveStudentId(filename, existingLabels = new Set()) {
  const base = stripExt(filename);
  let label = "";
  let sanitized = false;
  let noNumber = false;

  // 1) 순수 숫자 / 숫자번 / 숫자-숫자 형식 (권장 형식)
  if (/^\d+\s*번?$/.test(base)) {
    label = formatNumberLabel(base.replace(/\s+/g, ""));
  } else if (/^\d+(?:[-_\s]\d+)+$/.test(base)) {
    label = base.replace(/[\s_]+/g, "-");
  } else {
    // 2) 문자(이름·학교명 등)가 포함된 경우 — 개인정보 보호를 위해 숫자만 추출하고 나머지는 즉시 폐기
    sanitized = true;
    const hyphenNum = base.match(/(?:^|[^\d])(\d+(?:[-_]\d+)+)(?!\d)/);
    const plainNum = base.match(/\d+/);
    if (hyphenNum && hyphenNum[1].length <= 12) {
      label = hyphenNum[1].replace(/_/g, "-");
    } else if (plainNum && plainNum[0].length <= 10) {
      label = formatNumberLabel(plainNum[0]);
    } else {
      noNumber = true;
      let idx = 1;
      while (existingLabels.has(`미지정 #${idx}`)) idx++;
      label = `미지정 #${idx}`;
    }
  }

  // 3) 중복 번호 처리 ("1번"이 이미 있으면 "1번 (2)")
  let duplicate = false;
  let finalLabel = label;
  if (existingLabels.has(finalLabel)) {
    duplicate = true;
    let seq = 2;
    while (existingLabels.has(`${label} (${seq})`)) seq++;
    finalLabel = `${label} (${seq})`;
  }
  existingLabels.add(finalLabel);

  // 파일명·엑셀 시트명용 안전한 식별자 (숫자·하이픈·한글 '번'만)
  const safeFileId = finalLabel.replace(/[^\d가-힣-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "student";

  return {
    label: finalLabel,
    safeFileId,
    sanitized,
    noNumber,
    duplicate,
  };
}

// 파일명·엑셀 시트명용 안전한 식별자 (숫자·하이픈·한글 '번'만)
export function toSafeFileId(label) {
  return String(label || "").replace(/[^\d가-힣-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "student";
}

// 안전한 숫자 라벨(또는 빈 값)에 중복 방지·익명 번호를 부여한다
export function allocateStudentLabel(rawLabel, existingLabels = new Set(), { sanitized = false } = {}) {
  const cleaned = cleanManualNumber(rawLabel);
  let label = cleaned;
  let noNumber = false;
  if (!label) {
    noNumber = true;
    let idx = 1;
    while (existingLabels.has(`미지정 #${idx}`)) idx++;
    label = `미지정 #${idx}`;
  }
  let duplicate = false;
  let finalLabel = label;
  if (existingLabels.has(finalLabel)) {
    duplicate = true;
    let seq = 2;
    while (existingLabels.has(`${label} (${seq})`)) seq++;
    finalLabel = `${label} (${seq})`;
  }
  existingLabels.add(finalLabel);
  return {
    label: finalLabel,
    safeFileId: toSafeFileId(finalLabel),
    sanitized,
    noNumber,
    duplicate,
  };
}

// 나이스(NEIS) 엑셀 행의 학년·반/번호·반·번호·학번에서 이름 등 문자를 제외한 안전한 숫자 식별자를 만든다.
// ※ 학생개인번호·성명은 전달받지도, 사용하지도 않는다.
export function formatNeisStudentNumber({ grade, classNum, classNo, studentNo, studentId } = {}) {
  const gMatch = String(grade ?? "").trim().match(/^([1-6])(?:\s*학년)?$/);
  const g = gMatch ? gMatch[1] : "";

  const cnRaw = String(classNum ?? "").trim();
  if (cnRaw) {
    let m;
    // 엑셀이 "1/6"을 날짜("2026-01-06", "1/6/26", "1월 6일")로 자동 변환한 경우 복원
    if ((m = cnRaw.match(/^20\d{2}[-/.](\d{1,2})[-/.](\d{1,2})$/))) {
      const c = String(Number(m[1])), n = String(Number(m[2]));
      return g ? `${g}-${c}-${n}` : `${c}-${n}`;
    }
    if ((m = cnRaw.match(/^(\d{1,2})\/(\d{1,2})\/\d{2,4}$/))) {
      const c = String(Number(m[1])), n = String(Number(m[2]));
      return g ? `${g}-${c}-${n}` : `${c}-${n}`;
    }
    if ((m = cnRaw.match(/^(\d{1,2})\s*월\s*(\d{1,2})\s*일$/))) {
      const c = String(Number(m[1])), n = String(Number(m[2]));
      return g ? `${g}-${c}-${n}` : `${c}-${n}`;
    }
    // 3부분: 학년/반/번호 (예: "2/1/6", "2-1-6", "2학년 1반 6번")
    if ((m = cnRaw.match(/(?:^|[^\d])([1-6])\s*(?:학년\s*|[/\-_.])\s*(\d{1,2})\s*(?:반\s*|[/\-_.])\s*(\d{1,2})\s*번?(?!\d)/))) {
      return `${Number(m[1])}-${Number(m[2])}-${Number(m[3])}`;
    }
    // 2부분: 반/번호 (예: "1/6", "01/06", "1-6", "1반 6번")
    if ((m = cnRaw.match(/(?:^|[^\d])(\d{1,2})\s*(?:반\s*|[/\-_.])\s*(\d{1,2})\s*번?(?!\d)/))) {
      const c = String(Number(m[1])), n = String(Number(m[2]));
      return g ? `${g}-${c}-${n}` : `${c}-${n}`;
    }
    // 단일 숫자 (예: "20106" 또는 "6")
    if ((m = cnRaw.match(/^\d{1,6}(?=\s*번?$)/))) {
      return formatNumberLabel(m[0]);
    }
  }

  const cMatch = String(classNo ?? "").trim().match(/^(\d{1,2})(?:\s*반)?$/);
  const nMatch = String(studentNo ?? "").trim().match(/^(\d{1,6})(?:\s*번)?$/);
  if (cMatch && nMatch && nMatch[1].length <= 2) {
    const c = String(Number(cMatch[1])), n = String(Number(nMatch[1]));
    return g ? `${g}-${c}-${n}` : `${c}-${n}`;
  }
  if (nMatch) return formatNumberLabel(nMatch[1]);

  // 학번 (학생개인번호 10자리와 구분하기 위해 최대 8자리 이하 숫자·하이픈만 허용)
  const sidRaw = String(studentId ?? "").trim();
  if (sidRaw) {
    const hm = sidRaw.match(/^(\d{1,2}(?:[-/]\d{1,2}){1,2})$/);
    if (hm) return hm[1].replace(/\//g, "-").split("-").map((x) => String(Number(x))).join("-");
    const dm = sidRaw.match(/^(\d{1,8})$/);
    if (dm) return formatNumberLabel(dm[1]);
  }

  return "";
}

// 사용자가 UI에서 학생 번호를 수정할 때 검증 (숫자·하이픈·'번'만 허용하여 이름 입력 방지)
export function cleanManualNumber(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  if (/^\d+\s*번?$/.test(raw)) return formatNumberLabel(raw.replace(/\s+/g, ""));
  if (/^\d+(?:[-_\s]\d+)+$/.test(raw)) return raw.replace(/[\s_]+/g, "-");
  return "";
}
