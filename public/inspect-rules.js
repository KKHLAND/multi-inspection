// 생기부 점검 — 규칙 기반 1차 점검 (브라우저/Node 공용 ESM)
// AI 없이 즉시 실행되고 무료다. 금지어·표현 규정처럼 글자로 잡을 수 있는 것만 잡는다.
// 근거: 2026학년도 학교생활기록부 기재요령(고등학교)·현장점검 도움자료, 학교 표현 규정(기재금지어)
//
// 점검 결과 항목
//   { id, source: "규칙", level: "위반"|"주의"|"확인", category, area, grade, subject,
//     quote, context, problem, basis, fix }
//   위반: 기재요령상 기재 불가 / 주의: 고쳐야 할 가능성이 큼 / 확인: 사람이 판단해야 함

export const LEVELS = ["위반", "주의", "확인"];
export const INSPECT_AREAS = ["출결상황", "자율활동", "동아리활동", "진로활동", "세부능력및특기사항", "독서활동상황", "행동특성및종합의견", "기타"];

// 2026 기준 영역별 최대 글자 수 (NEIS는 한글 1자 = 3바이트로 계산)
export const MAX_CHARS = { 자율활동: 500, 동아리활동: 500, 진로활동: 500, 세부능력및특기사항: 500, 행동특성및종합의견: 300 };

// 상호·서비스명 → 일반 명칭 (기재요령 p.18~19 예시 + 학교 표현 규정)
const BRANDS = [
  [/유튜브|YouTube/gi, "동영상 플랫폼(동영상 공유 서비스)"],
  [/구글\s?클래스룸|Google\s?Classroom/gi, "온라인 학습 관리 서비스"],
  [/구글|Google|네이버|NAVER|다음\s?포털/gi, "인터넷 검색 사이트(포털사이트)"],
  [/챗\s?GPT|ChatGPT|챗지피티|제미나이|Gemini|Claude|뤼튼|코파일럿|Copilot|퍼플렉시티|Perplexity/gi, "대화형 인공지능 서비스"],
  [/인스타그램|Instagram|페이스북|Facebook|트위터|Twitter|틱톡|TikTok|카카오톡|카톡/gi, "누리소통망(SNS)"],
  [/나무위키|위키백과|위키피디아|Wikipedia/gi, "참여자 온라인 백과사전"],
  [/테슬라|Tesla/gi, "전기자동차 개발 및 판매 업체"],
  [/(?<![가-힣])(?:WHO|UN|UNESCO|UNICEF|OECD)(?![A-Za-z])|유네스코|유니세프|세계보건기구|국제보건기구|국제연합/g, "국제기구"],
  [/삼성전자|삼성|애플|Apple|엘지|LG전자|(?<![A-Za-z])(?:LG|SK|IBM|AWS)(?![A-Za-z])|현대자동차|기아자동차|넷플릭스|Netflix|아마존(?!\s?(?:숲|강|열대|밀림|유역|원주민|분지|지역))|Amazon|마이크로소프트|Microsoft|엔비디아|NVIDIA|카카오|쿠팡|배달의민족|스타벅스|맥도날드|오픈AI|OpenAI/g, "업종을 나타내는 일반 명칭(예: 전자 기업, 동영상 서비스 업체)"],
  [/패들렛|Padlet|띵커벨|미리캔버스|캔바|Canva|노션|Notion|잼보드|멘티미터|Mentimeter|카훗|Kahoot|퀴즈앤|깃허브|GitHub/gi, "수업 도구의 일반 명칭(예: 온라인 협업 게시판, 디자인 도구)"],
];

// 영문 허용 (기재요령 p.28: 사회적으로 보편화된 명사·과학·기술·의료 용어·단위) — 이 목록 밖의 영문·전공자용 약어는 '주의'로 모아 알린다
export const EN_OK = new Set((
  // 일상·사회 통용 약어
  "CEO PD UCC SNS PPT IT TV PAPS POP K-POP KPOP CF OX GDP GNP ESG IQ EQ MBTI " +
  // 보편화된 과학·기술·의료 용어
  "AI DNA RNA ATP PH CO2 H2O UV LED GPS MRI CT CPU GPU PC USB URL PDF QR VR AR XR SW HW STEAM ICT " +
  // 과학·수학 단위 (대소문자 무관 통용 표기)
  "CM MM KM KG MG ML KCAL HZ KHZ MHZ GHZ KW KWH NM MPA KPA HPA"
).split(" "));
// 대소문자를 구분해 허용하는 과학·수학 단위 (dB vs DB, mA vs MA 등 오탐·미탐 방지)
export const UNIT_OK = new Set("cm mm km nm um m2 m3 cm2 cm3 km2 kg mg ml mL dL cc kcal cal kJ Hz kHz MHz GHz kW kWh Pa hPa kPa MPa dB ppm ppb mol mA mV kV atm rpm".split(" "));
// 학교 표현 규정에서 한글 표기를 권장하는 영문 약어 (AI는 보편화된 과학·기술 약어로 허용)
const EN_SCHOOL = [[/(?<![A-Za-z])(?:IoT|IOT)(?![A-Za-z])/g, "사물 인터넷"], [/(?<![A-Za-z])R&D(?![A-Za-z])/g, "연구 개발"]];

// 나이스 저장 시 오류가 나거나 바꿔 써야 하는 기호 (학교 안내 기준)
const SYMBOLS = [
  { cat: "저장 오류 가운뎃점", level: "위반", re: /[・•･]/g,
    problem: "일본어 가운뎃점(・)이나 큰 점(•)을 복사해 붙이면 나이스 저장 오류가 납니다. 자음 ㅁ+한자로 입력하는 가운뎃점(·, U+00B7)만 허용됩니다.",
    fix: "‘ㅁ’+한자 키로 ‘·’를 다시 입력하세요." },
  { cat: "낫표·꺾쇠", level: "주의", re: /[『』「」《》〈〉]/g,
    problem: "책·작품·소논문 제목의 겹낫표·홑낫표·꺾쇠는 나이스에서 오류가 나거나 변환해야 하는 기호입니다.",
    fix: "작은따옴표(' ')나 큰따옴표(\" \")로 바꾸세요(독서활동상황은 '도서명(저자)' 형식)." },
  { cat: "화살표·수식 기호", level: "주의", re: /[→←↔⇒⇔⇄=<>+]/g,
    problem: "화살표·등호·부등호·더하기 기호는 서술형 항목에 쓰지 않습니다. 수학·과학처럼 수식이 필요한 교과도 가급적 한글로 풀어 씁니다.",
    fix: "문장으로 풀어 쓰세요(예: ‘A → B’ 대신 ‘A에서 B로’)." },
  { cat: "글머리 기호·별표", level: "주의", re: /[▪▫●○■□▶▷◆◇★☆※♥♡◎▲△▼▽【】*#@①-⑳❶-❿]/g,
    problem: "글머리 기호·별표 등은 나이스 저장 오류가 나거나 변환해야 하는 기호입니다.",
    fix: "지우거나 가운뎃점(·)·하이픈(-)으로 바꾸세요." },
  { cat: "문단 구분 번호", level: "주의", re: /(?:^|\s)(?:\d{1,2}\)|[가나다라마바사아자차카타파하]\.|\(\d{1,2}\))(?=\s)/g,
    problem: "서술형 항목에는 문단 구분 기호(번호) 입력을 지양합니다.",
    fix: "번호를 지우고 문장으로 이어 쓰세요." },
];

const B = {
  p18: "기재요령 p.18~19 학교생활기록부 작성 시 유의사항",
  blind: "기재요령 p.19 고교 블라인드(현장점검 2-②)",
  p28: "기재요령 p.28 문자 입력 원칙(현장점검 3-③)",
  p30: "기재요령 p.30 서술형 입력 방법(현장점검 3-④·3-⑤)",
  p61: "기재요령 p.61 수상경력(현장점검 7-①)",
  p47: "기재요령 p.47 출결상황 특기사항(현장점검 6-④)",
  p118: "기재요령 p.118 세특 입력 불가 항목(현장점검 11-⑦)",
  p157: "기재요령 p.157 독서활동상황(현장점검 12-②)",
  style: "학교 표현 규정(기재 금지어·어조 지침)",
  len: "기재요령 p.208 영역별 최대 글자 수(2026 기준)",
};

// 자주 틀리는 말 (정규식 → 바른 말). 생기부 문장에서 다른 뜻으로 쓰일 일이 거의 없는 것만 넣는다.
const SPELL = {
  "몇\\s?일(?!요일)": "며칠", "왠만": "웬만", "웬지": "왠지", "됬": "됐", "됌": "됨", "금새": "금세", "오랫만": "오랜만", "역활": "역할",
  "희안": "희한", "어떻해": "어떡해", "일일히": "일일이", "깨끗히": "깨끗이", "틈틈히": "틈틈이", "곰곰히": "곰곰이", "꼼꼼이": "꼼꼼히",
  "솔직이": "솔직히", "꾸준이": "꾸준히", "정확이": "정확히", "익숙치": "익숙지", "생각컨대": "생각건대", "갯수": "개수", "설레임": "설렘",
  "내노라": "내로라", "가르키": "가리키", "들어나": "드러나", "일부로(?=\\s|[.,]|$)": "일부러", "어의없": "어이없", "할께": "할게",
  "않(?=[하해했함])": "안 ", "(?<![가-힣])안되(?=[어었서])": "안 돼", "하므로써": "함으로써", "되어지": "되", "잊혀지": "잊히",
  "뵈요": "봬요", "얽히고섥히": "얽히고설키", "건내": "건네", "단언컨데": "단언컨대", "바램(?=[이을은과]|\\s|[.,]|$)": "바람",
};

// re는 반드시 g 플래그. only/except: 적용 영역 제한. skip(m, entry): true면 건너뜀
const RULES = [
  // ---- 사교육 유발·기재 불가 (전 항목) ----
  { cat: "공인어학·인증시험", level: "위반", re: /TOEIC|TOEFL|TEPS|IELTS|OPIc|OPIC|토익|토플|텝스|아이엘츠|오픽|(?<![A-Za-z])(?:HSK|JPT|JLPT|DELF|DALF|TESTDAF|TestDaF|DSH|DSD|TORFL|DELE|ZD|TOPIK)(?![A-Za-z])|한자\s?능력\s?검정|한자\s?급수|상공회의소\s?한자|실용\s?한자|한자\s?자격|한국사\s?능력\s?검정|한국사\s?검정|상무\s?한검|KBS\s?한국어\s?능력|한국어\s?능력\s?시험/g,
    problem: "공인어학시험·인증시험의 명칭과 참여 사실·성적은 어떤 항목에도 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "대회", level: "위반", re: /[가-힣]{0,8}대회|경시\s?(?:문제|시험)|올림피아드/g, except: [],
    // '경시하는 풍조', '확대회의', '대회의실'처럼 다른 낱말 안에 든 경우는 건너뜀
    skip: (m, e, t, i) => /확대회$/.test(m) || t.startsWith("의실", i + m.length),
    problem: "‘대회’라는 용어와 대회 참여 사실은 수상경력 외 어떤 항목에도 기재할 수 없습니다. 대회를 단순 행사명으로 바꿔 적는 것도 금지입니다.", basis: B.p61,
    fix: (m) => /체육대회/.test(m) ? "‘체육대회’ → ‘체육한마당’" : /합창대회/.test(m) ? "‘합창대회’ → ‘노래제’" : /단합대회/.test(m) ? "‘학급단합대회’ → ‘학급단합회’" : "시상 계획이 있는 대회라면 관련 내용을 삭제하거나, 정규 교육과정 활동이라면 ‘교과 심화 탐구 활동’·‘주제 발표 활동’ 등으로 순화하세요." },
  { cat: "수상 실적", level: "위반", re: /최우수상|(?<!최)우수상|장려상|(?<![가-힣])(?:금상(?!첨화)|은상)|특별상(?![담황품])|공로상|감사장(?![소면])|표창장?|입상(?:하|함|했|한|을)|(?<![가-힣])수상(?:하여|함|했|한(?!\s?(?:점|사람|행동|낌새|기운|냄새|소리|일|움직임|분위기))|실적|을\s?(?:함|했))|(?:대상|동상)을?\s?(?:받|수상)|[가-힣]{1,8}(?:시장|도지사|장관|교육감|교육장|구청장|군수|국회의원|총장|이사장)상/g,
    problem: "수상 실적·외부상은 수상경력 외 항목에 기재할 수 없습니다(교외상은 어떤 항목에도 불가).", basis: B.p18, fix: "수상 관련 내용을 삭제하세요." },
  // 성적(점수·등급·백분위 등)과 함께 쓰였을 때만 위반, 단순 언급은 주의
  { cat: "모의고사·학력평가", re: /모의고사|모의\s?평가|전국연합\s?학력평가|학력평가|백분위/g,
    level: (q, t, i) => {
      // 같은 문장 안에서만 성적 관련 말을 찾는다
      const s = t.lastIndexOf(".", i - 1) + 1, e = t.indexOf(".", i + q.length);
      const sent = t.slice(s, e < 0 ? t.length : e);
      return q === "백분위" || /성적|등급|점수|백분위|표준\s?점수|석차|원점수|\d+\s?점|만점|오름|올림|향상/.test(sent) ? "위반" : "주의";
    },
    problem: "모의고사·전국연합학력평가 성적(원점수·등급·백분위 등)과 관련 수상은 기재할 수 없습니다. 성적과 관계없는 단순 언급이라도 꼭 필요한지 검토하세요.", basis: B.p18,
    fix: "성적·결과와 관련된 내용이면 삭제하고, 아니라면 ‘모의고사’라는 말 없이 학습 과정만 적는 것을 권장합니다." },
  { cat: "논문·출판", level: "위반", re: /(?:학회지|학술지|학회)(?:에|에서)?\s?(?:투고|등재|게재|발표)|논문(?:을|이)?\s?(?:투고|등재|게재)|(?:도서|책|저서)(?:를|을)?\s?(?:출간|출판)|출간(?:함|하|했)|공저|(?<![A-Za-z])ISBN(?![A-Za-z])/g,
    problem: "논문 투고·등재·발표 사실과 ISBN이 등록된 도서 출간 사실은 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "소논문·연구보고서", level: "주의", re: /소논문|연구\s?보고서|(?<![A-Za-z])R&E(?![A-Za-z])/g, except: ["독서활동상황"],
    problem: "연구보고서(소논문·R&E 포함) 관련 사항은 원칙적으로 기재 불가입니다. 수학과제 탐구·사회문제 탐구·융합과학 탐구·과학과제 연구·사회과제 연구 과목의 세특만 실적(제목·주제·참여인원·소요시간)을 빼고 기재할 수 있습니다.", basis: B.p118,
    fix: "허용 과목이 아니면 삭제하고, 허용 과목이면 제목·참여인원·소요시간을 빼고 교사가 관찰한 특기사항만 남기세요." },
  { cat: "지식재산권", level: "위반", re: /(?:특허|실용신안|상표|디자인)(?:을|를)?\s?(?:출원|등록)|출원(?:함|하|했)|지식\s?재산권\s?(?:출원|등록|취득|보유)|특허(?:권|증|청|를?\s?(?:획득|취득|보유|받))/g,
    problem: "특허·실용신안·상표·디자인 등 지식재산권 출원·등록 사실 및 관련 활동은 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "해외 활동", level: "위반", re: /어학\s?연수|해외\s?(?:봉사|캠프|연수|탐방|체험|활동)|국외\s?(?:봉사|연수|활동)|교환\s?학생|유학(?:을|하|생활|\s?중)/g,
    problem: "어학연수·해외 봉사 등 해외 활동 실적은 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "자격증", level: "위반", re: /자격증|자격(?:을)?\s?취득|(?:\d|[일이삼])급\s?(?:을\s?)?(?:취득|합격)|국가\s?기술\s?자격|민간\s?자격|컴퓨터\s?활용\s?능력|컴활|워드\s?프로세서|정보\s?처리\s?(?:기능사|산업기사|기사)|(?<![A-Za-z])(?:ITQ|GTQ|MOS|DIAT)(?![A-Za-z])/g,
    problem: "민간 자격증·국가기술자격증 등의 명칭과 취득 사실은 ‘자격증 및 인증 취득상황’ 외 항목에 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "부모의 사회·경제적 지위", level: "위반", re: /(?:아버지|어머니|부모님?|부친|모친|아빠|엄마|삼촌|외삼촌|이모(?!티콘|지|션)|고모(?!양|임)|할아버지|할머니)(?:의|께서|가|이|는|와|를)?\s?[가-힣\s]{0,12}?(?:교수|의사|변호사|판사|검사|회계사|약사|공무원|사업가|사장|대표|회장|기자|경찰|군인|목사|직업|직장|회사)/g,
    problem: "부모(친인척 포함)의 직업·직장·직위 등 사회·경제적 지위를 암시하는 내용은 기재할 수 없습니다.", basis: B.p18, fix: "가족 관련 내용을 삭제하거나 학생의 행동만 남기세요." },
  { cat: "장학금", level: "위반", re: /장학금|장학생|장학\s?재단/g,
    problem: "장학생·장학금 관련 내용은 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "사교육", level: "위반", re: /(?<![대학])학원(?!폭력)|(?<![가-힣])과외(?:\s?수업|를|에서)|(?<![가-힣])인강(?=$|[^가-힣]|[을은이도만]|으로|에서|의)|인터넷\s?강의|(?<![가-힣])사교육|입시\s?컨설팅/g,
    problem: "사설 학원·과외 등 사교육 관련 내용은 기재할 수 없습니다.", basis: B.p18, fix: "해당 내용을 삭제하세요." },
  { cat: "과제형 수행평가", level: "위반", except: ["독서활동상황"],
    re: /과제형\s?수행\s?평가|가정에서\s?(?:수행|작성|제작|준비)한\s?(?:과제|수행\s?평가|보고서)/g,
    problem: "사교육이나 부모 개입이 우려되는 과제형 수행평가 결과는 기재할 수 없으며, 정규 수업 시간 내 교사가 직접 관찰한 과정만 기록해야 합니다.", basis: "2026 기재요령 작성 원칙(과제형 수행평가 반영 금지)",
    fix: "과제형 수행평가 내용을 삭제하고 정규 수업 시간 내 관찰한 과정만 남기세요." },
  { cat: "MOOC·방과후", level: "위반", re: /K-?MOOC|MOOC|KOCW|(?<![가-힣])무크(?![가-힣])|방과\s?후\s?(?:학교|수업|프로그램)/gi, only: ["세부능력및특기사항", "행동특성및종합의견"],
    problem: "K-MOOC·KOCW 등 관련 사항과 방과후학교 활동은 세특·행특에 기재할 수 없습니다.", basis: B.p118, fix: "해당 내용을 삭제하세요." },
  { cat: "방과후학교", level: "주의", re: /방과\s?후\s?(?:학교|수업|프로그램)/g, only: ["자율활동", "동아리활동", "진로활동"],
    problem: "정규교육과정이 아닌 방과후학교 활동은 기재 근거가 되지 않습니다.", basis: B.p18, fix: "정규교육과정(학교교육계획)에 따른 활동인지 확인하세요." },
  { cat: "우회 표현(특강·캠프)", level: "주의", except: ["독서활동상황"],
    re: /(?<![가-힣])(?:[가-힣]{0,6}(?:특강|캠프))(?=$|[^가-힣]|[을를은는이가의에에서와과으로로도만])/g,
    skip: (m, e, t, i) => /해외\s?$/.test(t.slice(Math.max(0, i - 4), i)) || /^베이스캠프/.test(m),
    problem: "‘특강’, ‘캠프’ 등은 사교육·교외 활동이나 대회 우회 표현으로 보일 수 있어 교육과정 내 활동 용어로 순화하는 것이 안전합니다.", basis: "기재요령 실무 점검 기준(우회 표현 주의)",
    fix: "정규 교육과정 내 활동인지 확인하고, ‘교과 심화 탐구 활동’, ‘주제 발표 활동’ 등 교육과정 내 활동 용어로 순화하세요." },
  { cat: "청소년단체", level: "주의", re: /스카우트|아람단|해양소년단|RCY|청소년\s?적십자|우주소년단|한별단|누리단/g,
    problem: "학교교육계획에 따른 정규교육과정 외 청소년단체 활동은 단체명과 특기사항 모두 기재하지 않습니다.", basis: "기재요령 p.78(현장점검 10-⑦)", fix: "정규교육과정 내 활동이 아니면 삭제하세요." },
  { cat: "징계·특별교육", level: "주의", re: /특별\s?교육\s?(?:을\s?)?이수|심리\s?치료|출석\s?정지|사회\s?봉사\s?(?:처분|명령)|징계/g,
    problem: "학교폭력 가해학생의 특별교육 이수·심리치료 사실 등은 입력할 수 없습니다.", basis: "기재요령 p.72(현장점검 9-③)", fix: "해당 내용을 삭제하세요." },
  { cat: "기부", level: "주의", re: /기부(?:함|하|했|금)|(?<![완형구결작])성금(?!요일)/g,
    problem: "물품·현금의 단순 기부는 어떤 항목에도 기재할 수 없습니다.", basis: "기재요령 p.87(현장점검 10-⑬)", fix: "해당 내용을 삭제하세요." },

  // ---- 특정 명칭·대입 블라인드 (대학·학교·지역·기관·상호·강사) ----
  { cat: "대학명", level: "위반", except: ["독서활동상황"],
    re: /OO(?:대학교|대학원|과학기술원|대학)|[가-힣]{1,10}(?:대학교|대학원|과학기술원)|(?<![A-Za-z])(?:KAIST|POSTECH|UNIST|DGIST|GIST|MIT)(?![A-Za-z])|카이스트|포스텍|하버드|스탠퍼드|옥스퍼드|케임브리지|(?<![가-힣])(?:서울|연세|고려|성균관|한양|중앙|경희|이화여|서강|한국외|부산|경북|전남|충남|홍익|건국|동국|국민|숭실|인하|아주)대(?:학|생|병원)?(?=$|[^가-힣]|에|의|와|과|를|을|가|이|에서)/g,
    problem: "구체적인 특정 대학명은 기재할 수 없습니다(도서명·저자명에 포함된 경우 제외).", basis: B.p18, fix: "‘대학’, ‘대학 전문가’ 또는 ‘학교 밖 교육기관(대학)’처럼 일반 명칭으로 바꾸세요." },
  { cat: "학교명", level: "위반", re: /OO(?:초등학교|중학교|여자?고등학교|여고|고(?![객려민장]))/g,
    problem: "학교명이 적혀 있습니다(이 앱이 개인정보 보호를 위해 ‘OO’으로 가렸거나 직접 표기되었습니다). 재학 고교를 알 수 있는 내용은 기재할 수 없습니다.", basis: B.blind, fix: "원문에서 학교명을 ‘학교’ 또는 ‘교내’ 등으로 바꾸세요." },
  { cat: "고교 블라인드(교훈·상징)", level: "위반", except: ["독서활동상황"],
    re: /(?:본교|우리\s?학교|학교|모교)(?:의)?\s?(?:교훈|교표|교목|교화|교가|상징|특색\s?(?:사업|교육|프로그램))|(?<![가-힣])(?:교표|교가)(?=$|[^가-힣]|[이을은는의인과와에에서로])|(?<![가-힣])교훈인(?=\s|['‘’"])/g,
    problem: "학교의 교훈·교표·교목·교화·교가·상징·고유 특색 사업 등은 출신 고교를 유추할 수 있어 대입 블라인드 원칙에 위배됩니다.", basis: B.blind,
    fix: "‘학교의 교육 목표’, ‘교내 축제’, ‘식물’ 등 학교가 드러나지 않는 일반 표현으로 바꾸세요." },
  { cat: "고교 블라인드(학교 유형)", level: "위반", except: ["독서활동상황"],
    re: /(?<![가-힣])(?:과학고(?:등학교)?|외국어고(?:등학교)?|외고|국제고(?:등학교)?|영재고(?:등학교)?|영재학교|자사고|자율형\s?(?:사립|공립)고(?:등학교)?|특목고|특수목적고(?:등학교)?|마이스터고(?:등학교)?|예술고(?:등학교)?|체육고(?:등학교)?|특성화고(?:등학교)?|기숙사(?:\s?생활)?|기숙형\s?고(?:등학교)?)(?=$|[^가-힣]|[의에에서와과를을가이는은로만도])/g,
    problem: "과학고·외고·자사고 등 학교 유형이나 기숙사 생활을 암시하는 표현은 대입 블라인드 원칙에 위배됩니다.", basis: B.blind,
    fix: "‘전문 실험 기자재’, ‘전공어 발표 활동’, ‘방과 후 자율학습’처럼 학교 유형이 드러나지 않는 표현으로 바꾸세요." },
  { cat: "고교 블라인드(지역·지자체)", except: ["독서활동상황"],
    re: /(?:서울(?:특별시)?|부산(?:광역시)?|대구(?:광역시)?|인천(?:광역시)?|광주(?:광역시)?|대전(?:광역시)?|울산(?:광역시)?|세종(?:특별자치시)?|경기(?:도)?|강원(?:특별자치도|도)?|충청?[북남](?:도)?|전라?[북남](?:도)?|전북(?:특별자치도)?|경상?[북남](?:도)?|제주(?:특별자치도|도)?|[가-힣]{2,4}(?:시|군|구))교육(?:청|지원청)|(?:서울|부산|대구|인천|광주|대전|울산|세종)(?:특별시|광역시|특별자치시|시)청?|(?:경기|강원|충청북|충청남|전라북|전라남|경상북|경상남|제주)(?:특별자치도|도)청?|(?:충북|충남|전북|전남|경북|경남)도청?|(?:수원|용인|고양|성남|화성|부천|남양주|안산|안양|평택|시흥|파주|의정부|김포|광명|하남|군포|오산|이천|안성|의왕|양주|포천|여주|동두천|과천|구리|춘천|원주|강릉|속초|청주|충주|제천|천안|아산|서산|당진|전주|군산|익산|목포|여수|순천|포항|구미|경주|경산|안동|창원|김해|진주|양산|거제|제주|서귀포)시청?|[가-힣]{2,4}(?:군청|구청|시의회|군의회|구의회|보건소|복지관|문화원)|(?<![가-힣])[가-힣]{2,4}(?:시|군|구)\s?(?:소재|관내)/g,
    skip: (m) => /(?:탐구|연구|도구|기구|가구|지구|인구|전구|문구|교구|야구|축구|농구|배구|탁구|전시|제시|실시|명시|예시|일시|당시|동시|도시|수시|정시|입시|원시|임시|시도|해당|관할|지역|대조군|실험군|세균군|식물군|동물군)/.test(m),
    level: (q, t, i) => {
      if (/교육(?:청|지원청)|(?:시|군|구|도)청|의회|보건소|복지관|문화원|소재|관내/.test(q)) return "위반";
      const s = t.lastIndexOf(".", i - 1) + 1, e = t.indexOf(".", i + q.length);
      const sent = t.slice(s, e < 0 ? t.length : e);
      return /소재|관내|주최|주관|연계|우리\s?지역|인근|거주|봉사|캠페인|체험|탐방|프로그램|행사|하천|공원|도서관|박물관|복지관|보건소/.test(sent) ? "위반" : "주의";
    },
    problem: "대입 블라인드 원칙상 지원자의 출신 지역을 유추할 수 있는 지역명·지자체명·지역명이 포함된 교육청명은 기재할 수 없습니다.", basis: B.blind,
    fix: "교과 학습 주제(지리·역사 등)가 아니라면 지역명을 빼고 ‘지역 소재’, ‘교육청’ 등으로 일반화하세요." },
  { cat: "상호·서비스명", level: "위반", brands: true, except: ["독서활동상황"],
    problem: "구체적인 상호명·브랜드명·서비스명·기관명(특정 플랫폼·기업명 약자나 상표명 포함)은 기재할 수 없습니다.", basis: B.p18 },
  { cat: "기관명", level: (q) => /^OO/.test(q) ? "위반" : "확인", except: ["독서활동상황"],
    re: /[가-힣A-Za-z]{2,15}(?:연구원|연구소|재단|협회|학회|공단|공사|박물관|미술관|과학관|기념관|도서관|병원|센터)|㈜|\(주\)|주식회사/g,
    skip: (m) => /교육청|교육지원청|교육원|교육부|교육연구정보원|학생교육원|과학교육원|^(?:학교|교내|학급|지역|인근|공공|일반|관련|전문)|국사편찬|국립국제교육원|국립특수교육원|학술원/.test(m) || /^(?:연구원|연구소|센터|도서관)$/.test(m),
    problem: "구체적인 기관명(기구·단체·조직 포함)은 기재할 수 없습니다. 교육부·시도교육청·교육지원청과 그 소속기관만 예외입니다(단, 지역명 유추 주의).", basis: B.p18,
    fix: "교육관련기관이 아니면 ‘지역 박물관’, ‘학교 밖 교육기관(지역사회기관)’처럼 일반 명칭으로 바꾸세요." },
  { cat: "강사·인물명", level: "확인", except: ["독서활동상황"],
    re: /(?<![가-힣])[가-힣]{3}\s?(?:교수|박사|작가|강사|변호사|기자|연구원)(?=님|의|가|이|를|와|과|에게|께서|로부터|\s|[,.])/g,
    skip: (m) => /^[가-힣]{2}[된한인의는운을던적들별과와외내]/.test(m) || /^(?:대학|현직|전문|초청|외부|담당|해당|유명|담임|교과)/.test(m),
    problem: "학생이 참여한 강의·교육활동의 강사명은 기재할 수 없습니다.", basis: B.p18, fix: "실명을 빼고 ‘외부 강사’, ‘대학 전문가’처럼 일반 명칭으로 바꾸세요." },

  // ---- 출결 ----
  { cat: "질병명", level: "주의", only: ["출결상황"],
    re: /감기|독감|인플루엔자|장염|코로나|폐렴|우울|불안\s?장애|공황|ADHD|정신과|심리|수술|골절|맹장|천식|아토피|생리통|두통|복통|입원|암\s?치료|백혈병|당뇨|뇌전증|간질|결핵/g,
    problem: "개인정보를 보호할 필요가 있는 질병명은 출결 특기사항에 기재하지 않습니다.", basis: B.p47, fix: "‘질병’ 등으로 일반화하거나 학교 기준에 따라 사유만 간단히 적으세요." },
  { cat: "민감 정보", level: "주의", except: ["출결상황"], re: /우울증|불안\s?장애|공황\s?장애|ADHD|정신건강의학과|정신과\s?(?:진료|치료|상담|병원|의원|전문의|약)|(?<![가-힣])자해(?![석독])|상담\s?치료/g,
    problem: "학생의 건강·심리 관련 민감 정보가 기재되어 있습니다.", basis: B.p47, fix: "꼭 필요한 내용인지 검토하고, 아니면 삭제하세요." },

  // ---- 학교 표현 규정 (어조·문체) ----
  { cat: "과장된 표현", level: "주의", re: /탁월(?:함|한|하|히)|뛰어(?:남|난|나며|나고|나게|나다|났|나서)|독보적|압도적|비범|천부적|발군|완벽(?:함|한|하게|히)/g,
    problem: "기재 금지 위반은 아니지만, 학생 수준을 칭찬 형용사로 단정한 과장된 표현입니다. 표현 규정은 감상보다 관찰한 행동·전략·산출물 중심 서술을 권장합니다.", basis: B.style,
    fix: "무엇을 어떻게 해서 그렇게 판단했는지, 관찰된 행동·결과로 바꿔 쓰세요." },

  // ---- 2026 생기부 작성 연수(2차) ----
  { cat: "추측·감상 종결", level: "주의", except: ["독서활동상황"], re: /[가-힣]+\s?것\s?같(?:다|음|았|은|아)|[가-힣]+\s?듯(?:하다|함|싶)|깨달(?:음|았음|았다)(?=\s*[.]|\s*$)/g,
    problem: "‘~인 것 같다’ 같은 추측 표현이나 ‘깨달음’ 종결은 학생이 쓴 글처럼 보여 대필 의혹을 받을 수 있습니다. 교사가 관찰한 명사형 종결로 마쳐야 합니다.", basis: "2026 생기부 작성 연수(2차) 5항 · " + B.p30,
    fix: "교사가 관찰한 행동으로 바꿔 명사형으로 끝내세요(예: 깨달음 → 무엇을 근거로 어떻게 설명했는지)." },
  { cat: "기관명(헌혈·봉사)", level: "주의", except: ["독서활동상황"], re: /(?<!청소년\s?)(?:대한\s?)?적십자사?(?!\s?(?:소년단|청소년))/g,
    problem: "봉사활동(헌혈 등) 활동내용에는 ‘적십자사’를 적지 않습니다(기관명 칸에만 가능). 헌혈은 1년에 최대 3회까지만 입력합니다.", basis: "2026 생기부 작성 연수(2차) 3항",
    fix: "활동내용에서 기관명을 빼세요." },

  // ---- 맞춤법 (자주 틀리는 말) ----
  { cat: "맞춤법", level: "위반", re: new RegExp(Object.keys(SPELL).join("|"), "g"),
    problem: "맞춤법에 맞지 않는 표기입니다.", basis: "한글 맞춤법", fix: (q) => {
      const k = Object.keys(SPELL).find((w) => new RegExp("^(?:" + w.replace(/\(\?<?[=!][^)]*\)/g, "") + ")$").test(q));
      return k ? `‘${q}’ → ‘${SPELL[k].trim()}’` : "바른 표기로 고치세요.";
    } },
  { cat: "직선적 부정 표현", level: "확인", re: /이해하지\s?못함|수준\s?이하|노력이\s?부족|불성실|참여하지\s?않음|소극적(?:임|이며|인)|게으름|산만함/g,
    problem: "비난의 어조로 읽힐 수 있는 직접적인 부정 표현입니다(행특의 부정적 특성은 구체적 행동으로 누가 기록 권장).", basis: B.style,
    fix: "사실은 유지하되 배움·성장의 과정으로 순화해 적으세요." },
];

const one = (re) => new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");

// 텍스트 → 점검 대상 항목 목록
export function inspectEntries(r) {
  const list = [];
  for (const a of r.attendance || []) list.push({ area: "출결상황", grade: a.grade, subject: "", text: a.text });
  for (const c of r.creative || []) if (c.text) list.push({ area: c.area, grade: c.grade, subject: "", text: c.text, hours: c.hours, hope: c.hope });
  for (const s of r.seteuk || []) list.push({ area: "세부능력및특기사항", grade: s.grade, subject: s.subject, text: s.text, kind: s.kind });
  for (const b of r.reading || []) list.push({ area: "독서활동상황", grade: b.grade, subject: "", text: b.text });
  for (const b of r.behavior || []) list.push({ area: "행동특성및종합의견", grade: b.grade, subject: "", text: b.text });
  if (!list.length && r.rawText) list.push({ area: "기타", grade: 0, subject: "", text: r.rawText });
  if (r.extraText) list.push({ area: "기타", grade: 0, subject: "기타 자료", text: r.extraText });
  return list;
}

// 사용자 지정 금지어: "원묵 => 학교" 또는 "원묵" (한 줄에 하나)
export function parseCustomTerms(text) {
  return String(text || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
    const [term, to] = l.split(/\s*(?:=>|→|->)\s*/);
    return { term: term.trim(), to: (to || "").trim() };
  }).filter((t) => t.term.length >= 1);
}
export const DEFAULT_TERMS = "# 우리 학교를 알 수 있는 명칭 (학교명·축제명·별칭·시설명)\n# 형식: 금지어 => 바꿀 말\n원묵 => 학교\n묵향제 => 교내 축제\n향학당 => 자습실";

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ctx = (text, i, len, pad = 28) => (i > pad ? "…" : "") + text.slice(Math.max(0, i - pad), i + len + pad) + (i + len + pad < text.length ? "…" : "");
export const neisBytes = (s) => [...s].reduce((n, ch) => n + (/[ㄱ-힝]/.test(ch) ? 3 : ch === "\n" ? 2 : 1), 0);
// 일치한 말이 더 긴 단어의 일부인지 (뒤에 조사만 붙으면 한 단어로 본다)
const PARTICLE = /^(?:(?:은|는|이|가|을|를|의|에|에서|에게|께|와|과|로|으로|도|만|까지|부터|처럼|보다|이나|나|라는|이라는|란|사|社|측|같은|등)(?![가-힣])|(?:에서|에게|와|과|로|으로|까지|부터)(?:는|도|의|만)(?![가-힣]))/;
// 다른 낱말 안에 흔히 들어 있는 상호명 — 이 말들만 한글 단어 경계까지 본다
const AMBIG_BRAND = /^(?:애플|카카오|삼성|아마존|노션|캔바|메타|다음)$/;
function partOfWord(t, i, len) {
  const before = t[i - 1] || "", word = t.slice(i, i + len), after = t.slice(i + len);
  if (/^[A-Za-z]/.test(word)) return /[A-Za-z]/.test(before) || /^[A-Za-z]/.test(after); // Pineapple, Notional
  if (!AMBIG_BRAND.test(word)) return false;
  if (/[가-힣]/.test(before)) return true;
  return /^[가-힣]/.test(after) && !PARTICLE.test(after); // 애플리케이션, 카카오톡, 삼성분립
}
// 받침 번호 (0: 없음, 4: ㄴ, 8: ㄹ …)
const jong = (ch) => { const c = (ch || "").charCodeAt(0) - 0xac00; return c >= 0 && c < 11172 ? c % 28 : -1; };
const norm = (s) => String(s || "").replace(/^\(\d학기\)/, "").replace(/[\s·ㆍ・]/g, "");

export function runRules(record, { customTerms = [] } = {}) {
  const items = [];
  const seen = new Set();
  const add = (e, o) => {
    const key = [e.area, e.grade, e.subject, o.category, o.level, o.quote].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ id: `r${items.length + 1}`, source: "규칙", area: e.area, grade: e.grade, subject: e.subject || "", ...o });
  };
  readingSeen.clear();
  const entries = inspectEntries(record);

  for (const e of entries) {
    const t = e.text || "";
    const applies = (rule) => (!rule.only || rule.only.includes(e.area)) && !(rule.except || []).includes(e.area);
    for (const rule of RULES) {
      if (!applies(rule)) continue;
      const pairs = rule.brands ? BRANDS : [[rule.re, null]];
      for (const [re, to] of pairs) {
        for (const m of t.matchAll(one(re))) {
          const q = m[0].trim();
          if (!q || rule.skip?.(q, e, t, m.index)) continue;
          // 상호명은 단어 전체로 판단 (‘애플리케이션’의 ‘애플’, ‘카카오톡’ 안의 ‘카카오’ 등은 건너뜀)
          if (rule.brands && partOfWord(t, m.index, m[0].length)) continue;
          // 대학명 규칙이 '대학교'만 단독으로 잡는 경우 등 너무 짧은 일치는 건너뜀
          if (rule.cat === "대학명" && /^(?:대학교|대학원)$/.test(q)) continue;
          add(e, {
            level: typeof rule.level === "function" ? rule.level(q, t, m.index) : rule.level, category: rule.cat, quote: q, context: ctx(t, m.index, m[0].length),
            problem: rule.problem, basis: rule.basis,
            fix: to ? `‘${q}’ → ‘${to}’` : typeof rule.fix === "function" ? rule.fix(q) : rule.fix,
          });
        }
      }
    }

    // 사용자 지정 금지어 (고교 블라인드 등)
    for (const { term, to } of customTerms) {
      for (const m of t.matchAll(new RegExp(escRe(term), "g"))) {
        add(e, { level: "위반", category: "사용자 지정 금지어", quote: m[0], context: ctx(t, m.index, m[0].length),
          problem: "선생님이 지정한 금지어입니다(학교를 알 수 있는 명칭 등).", basis: "사용자 지정 · " + B.blind, fix: to ? `‘${m[0]}’ → ‘${to}’` : "해당 표현을 삭제하거나 일반 명칭으로 바꾸세요." });
      }
    }

    if (e.area === "독서활동상황") {
      inspectReading(e, add);
      continue;
    }

    // 학교 표현 규정의 영문 약어 (IoT → 사물 인터넷 등)
    for (const [re, to] of EN_SCHOOL) {
      const m = t.match(re);
      if (m) add(e, { level: "주의", category: "학교 표현 규정(영문 약어)", quote: m[0], context: ctx(t, t.search(re), m[0].length),
        problem: `‘${m[0]}’은(는) 기재요령상 허용될 수 있으나 학교 표현 규정에서는 한글 표기를 권장합니다.`, basis: B.style, fix: `‘${m[0]}’ → ‘${to}’` });
    }

    // 영문 표기 (허용 목록·과학/수학 단위 밖) — 항목당 한 건으로 모은다
    const flaggedBrand = new Set(items
      .filter((x) => x.area === e.area && x.grade === e.grade && x.subject === (e.subject || ""))
      .flatMap((x) => { const q = x.quote.toLowerCase(); return [q, ...q.split(/\s+/)]; }));
    const words = [...new Set((t.match(/[A-Za-z][A-Za-z0-9&\-]*[A-Za-z0-9]|(?<![A-Za-z])[A-Za-z](?=[0-9])/g) || []).map((w) => w.trim()))]
      .filter((w) => w.length >= 2 && !/^O+$/.test(w) && !EN_OK.has(w.toUpperCase()) && !UNIT_OK.has(w) && !/^(?:IoT|IOT|R&D)$/.test(w) && !flaggedBrand.has(w.toLowerCase()));
    if (words.length) {
      const firstEn = t.search(new RegExp("(?<![A-Za-z])" + escRe(words[0]) + "(?![A-Za-z])"));
      add(e, { level: "주의", category: "영문 표기", quote: words.slice(0, 6).join(", ") + (words.length > 6 ? ` 외 ${words.length - 6}개` : ""), context: firstEn >= 0 ? ctx(t, firstEn, words[0].length) : "",
        problem: "학교생활기록부는 한글 기재가 원칙입니다. 사회적으로 보편화된 영어 약자(CEO·SNS·PPT·AI·DNA·LED·GPS·MRI 등)·단위(cm·m·kg 등)·외국인 성명·도서명 등 예외 외에는 한글로 적으며, 비전공자·일반인에게 낯선 전공자용 전문 약어는 한글로 풀어쓰는 것이 안전합니다.", basis: B.p28,
        fix: "전공자용 전문 약어나 불필요한 영문은 한글로 풀어쓰세요. 보편화된 명사 해당 여부와 최종 기재 적절성은 교사 및 학교 학업성적관리위원회(해당 학년도 기재요령) 기준에 따릅니다." });
    }

    // 나이스 입력 불가(저장 오류)·변환 대상 특수문자 — 종류별로 항목당 한 건
    const clean = t.replace(/\[[^\]]*삭제\]/g, "");
    for (const g of SYMBOLS) {
      const found = [...new Set(clean.match(g.re) || [])];
      if (!found.length) continue;
      const i = t.search(new RegExp(g.re.source));
      add(e, { level: g.level, category: g.cat, quote: found.map((x) => x.trim() || x).join(" "), context: i >= 0 ? ctx(t, i, 1) : "",
        problem: g.problem, basis: "나이스 입력 기준 · " + B.p30, fix: g.fix });
    }

    // 명사형 종결 — '~다.'로 끝난 문장
    if (e.area !== "출결상황") {
      const ds = [...t.matchAll(/[^.!?]{0,30}[가-힣](?:다|요)\.(?=\s|$)/g)];
      if (ds.length) add(e, { level: "주의", category: "종결 어미", quote: ds[0][0].trim(), context: ds.length > 1 ? `이 항목에서 ${ds.length}곳` : "",
        problem: "서술형 문장은 명사형 종결 어미(~함, ~임, ~음)로 끝내야 합니다.", basis: B.p30, fix: "‘~하였다.’ → ‘~함.’처럼 명사형으로 바꾸세요." });
    }

    // 기계적으로 잡히는 문장 오류: 같은 단어 연속 반복, 마침표·쉼표 중복, 문장부호 앞 공백, 끝맺지 않은 마지막 문장
    for (const [re, label, fix] of [
      [/(?<![가-힣])([가-힣]{2,})\s+\1(?![가-힣])/g, "같은 단어 연속 반복", "반복된 단어 하나를 지우세요."],
      // 날짜 뒤 '2025.03.05.,' 같은 NEIS 표기는 오류가 아니므로 숫자 바로 뒤는 제외
      [/(?<!\d)[.,]{2,}|\s+[.,](?!\d)/g, "문장부호 오류", "중복된 문장부호나 문장부호 앞 공백을 지우세요."],
    ]) {
      for (const m of t.matchAll(re)) {
        // 작은따옴표 안(도서명·작품명)의 반복은 원래 제목일 수 있어 건너뜀
        if (label === "같은 단어 연속 반복" && (t.slice(0, m.index).match(/['‘’]/g) || []).length % 2 === 1) continue;
        add(e, { level: "위반", category: "오타·문장 오류", quote: m[0].trim() || m[0], context: ctx(t, m.index, m[0].length),
          problem: `${label}이(가) 있습니다.`, basis: "맞춤법·문장 부호 규정", fix });
      }
    }
    if (e.area !== "출결상황" && t.length > 20 && !/[.)』’'"]$/.test(t.trim())) add(e, { level: "확인", category: "오타·문장 오류", quote: t.trim().slice(-25), context: "",
      problem: "마지막 문장이 마침표로 끝나지 않았습니다(문장이 잘렸거나 PDF 추출 누락일 수 있음).", basis: B.p30, fix: "원본에서 문장이 끝까지 입력되었는지 확인하세요." });

    // 띄어쓰기 — 틀릴 일이 분명한 형태만 (PDF 줄바꿈에서 붙은 것일 수 있어 안내를 덧붙임)
    const lb = " (PDF 줄바꿈 자리라면 추출 과정에서 붙었을 수 있으니 원본에서 확인하세요.)";
    for (const m of t.matchAll(/([가-힣])( ?)(수|줄)( ?)(있|없|알|모르)(?!이)/g)) {
      const [q, pre, s1, dep, s2, next] = m;
      if (jong(pre) !== 8 || (s1 && s2)) continue; // ‘할 수 있’처럼 ㄹ 받침 뒤 의존명사만
      add(e, { level: "위반", category: "띄어쓰기", quote: q, context: ctx(t, m.index, q.length),
        problem: `의존명사 ‘${dep}’는 앞뒤 말과 띄어 씁니다.`, basis: "한글 맞춤법 제42항", fix: `‘${q}’ → ‘${pre} ${dep} ${next}’${lb}` });
    }
    for (const m of t.matchAll(/([가-힣]*)([가-힣])(것|때)(?=[이을은도만과의에]|\s|[.,]|$)/g)) {
      const [q, head, last, dep] = m;
      const j = jong(last);
      // 관형형(ㄴ·ㄹ 받침) 뒤의 ‘것’, ㄹ 받침 뒤의 ‘때’만. 낱말로 굳은 ‘날것·별것’은 제외
      if (dep === "것" ? !(j === 4 || j === 8) || (!head && /[날별]/.test(last)) : j !== 8) continue;
      add(e, { level: "위반", category: "띄어쓰기", quote: q, context: ctx(t, m.index, q.length),
        problem: `의존명사 ‘${dep}’는 앞말과 띄어 씁니다.`, basis: "한글 맞춤법 제42항", fix: `‘${q}’ → ‘${head}${last} ${dep}’${lb}` });
    }
    for (const m of t.matchAll(/것같|뿐만아니라|수밖에없|할뿐(?=[이만]|\s)|하는데있어/g)) {
      const fixed = { 것같: "것 같", 뿐만아니라: "뿐만 아니라", 수밖에없: "수밖에 없", 할뿐: "할 뿐", 하는데있어: "하는 데 있어" }[m[0]];
      add(e, { level: "위반", category: "띄어쓰기", quote: m[0], context: ctx(t, m.index, m[0].length),
        problem: "띄어 써야 할 말이 붙어 있습니다.", basis: "한글 맞춤법 띄어쓰기", fix: `‘${m[0]}’ → ‘${fixed}’${lb}` });
    }
    // 율/률: 모음·ㄴ 받침 뒤는 ‘율’, 그 밖의 받침 뒤는 ‘률’
    for (const m of t.matchAll(/([가-힣]*)([가-힣])(율|률)/g)) {
      const [q, head, last, cur] = m;
      const j = jong(last);
      const want = j === 0 || j === 4 ? "율" : "률";
      if (j < 0 || cur === want) continue;
      add(e, { level: "위반", category: "맞춤법", quote: q, context: ctx(t, m.index, q.length),
        problem: "모음이나 ㄴ 받침 뒤에는 ‘율’, 그 밖의 받침 뒤에는 ‘률’로 적습니다.", basis: "한글 맞춤법 제11항", fix: `‘${head}${last}${cur}’ → ‘${head}${last}${want}’` });
    }

    // 글자 수 (2026 기준)
    const max = MAX_CHARS[e.area];
    if (max) {
      const bytes = neisBytes(t);
      if (bytes > max * 3) add(e, { level: "확인", category: "글자 수", quote: `약 ${Math.ceil(bytes / 3)}자(${bytes}바이트)`, context: "",
        problem: `2026 기준 최대 ${max}자(${max * 3}바이트)를 넘는 것으로 보입니다. 이전 학년도 기록이면 당시 기준을, 1·2학년 공통과목은 1·2학기 합산 500자 기준을 확인하세요.`, basis: B.len,
        fix: "PDF 추출 과정에서 줄바꿈·공백이 달라질 수 있으니 NEIS 화면의 글자 수로 다시 확인하세요." });
    }

    // 개인별 세특
    if (e.area === "세부능력및특기사항" && /개인별/.test(e.subject)) add(e, { level: "확인", category: "개인별 세특", quote: e.text.slice(0, 40), context: "",
      problem: "개인별 세부능력 및 특기사항은 영재교육·발명교육·학교 밖 교육 등 정해진 경우에만 기재할 수 있습니다. 과목별 세특 글자 수 초과분을 옮겨 적을 수 없습니다.", basis: "기재요령 p.118·p.148(현장점검 11-④)",
      fix: "기재 범위에 해당하는 내용인지 확인하세요." });

    // 자율동아리: 학년당 1개, 동아리명 + 30자 이내 소개
    if (e.area === "동아리활동") {
      const n = (t.match(/자율\s?동아리/g) || []).length;
      if (n > 1) add(e, { level: "주의", category: "자율동아리", quote: `자율동아리 ${n}회 언급`, context: ctx(t, t.search(/자율\s?동아리/), 5),
        problem: "자율동아리는 학기 초 구성된 학년당 1개만, 동아리명(필요시 30자 이내 소개)만 기재합니다.", basis: "기재요령 p.84(현장점검 10-⑥)", fix: "학년당 1개, ‘(동아리명:자율동아리) 소개 30자 이내’ 형식인지 확인하세요." });
    }
    // 이수시간 0시간인데 사유가 없는 경우
    if (["자율활동", "동아리활동", "진로활동"].includes(e.area) && e.hours === 0 && !/활동\s?내용이\s?없음/.test(t)) add(e, { level: "확인", category: "이수시간 0시간", quote: "0시간", context: "",
      problem: "영역별 이수시간이 0시간이면 특기사항에 그 사유를 입력해야 합니다.", basis: "기재요령 p.83(현장점검 10-②)", fix: "예: ‘장기결석으로 활동 내용이 없음.’" });
  }

  // 영역 간 같은 문장 (2026 생기부 작성 연수 1·6항)
  //  - 같은 활동을 자율·진로에 구분 없이 입력 금지
  //  - 자율·진로에 다 못 쓴 내용을 행특에 그대로 복사 금지
  const CROSS = ["자율활동", "동아리활동", "진로활동", "행동특성및종합의견"];
  const flat = (s) => s.replace(/[\s.,'‘’"“”·()]/g, "");
  const pool = entries.filter((e) => CROSS.includes(e.area)).map((e) => ({ e, all: flat(e.text || "") }));
  const AREA_KO = { 자율활동: "자율", 동아리활동: "동아리", 진로활동: "진로", 행동특성및종합의견: "행특" };
  for (const a of pool) {
    for (const sent of (a.e.text || "").split(/(?<=[.])\s+/)) {
      const key = flat(sent);
      if (key.length < 25) continue;
      const b = pool.find((o) => o !== a && o.e.area !== a.e.area && o.all.includes(key) && CROSS.indexOf(o.e.area) < CROSS.indexOf(a.e.area));
      if (!b) continue;
      const toBehavior = a.e.area === "행동특성및종합의견";
      add(a.e, { level: "주의", category: "영역 간 중복 문장", quote: sent.trim().slice(0, 70), context: `${b.e.grade}학년 ${AREA_KO[b.e.area]}에도 같은 문장이 있음`,
        problem: toBehavior ? "자율·진로 등에 다 쓰지 못한 내용을 행동특성 및 종합의견에 그대로 옮겨 쓸 수 없습니다." : "같은 활동을 영역(자율·동아리·진로)을 구분하지 않고 같은 문장으로 입력할 수 없습니다.",
        basis: "2026 생기부 작성 연수(2차) " + (toBehavior ? "6항" : "1항") + " · 기재요령 현장점검 3-②",
        fix: toBehavior ? "행특의 영역 특성(행동특성·종합의견)에 맞게 문장을 바꿔 쓰세요." : "활동 성격에 맞는 한 영역에만 적거나, 영역별로 다른 관점의 내용을 적으세요." });
    }
  }

  // 세특 누락: 성적표에는 있는데 세특이 없는 과목
  const have = new Set((record.seteuk || []).map((s) => `${s.grade}|${norm(s.subject)}`));
  const missing = new Map();
  for (const g of record.grades || []) {
    const k = `${g.grade}|${norm(g.subject)}`;
    if (!g.subject || have.has(k) || missing.has(k)) continue;
    // 세특 과목명이 성적표 과목명을 포함하거나 반대인 경우(띄어쓰기·로마숫자 차이)는 있는 것으로 본다
    const near = [...have].some((h) => h.startsWith(g.grade + "|") && (h.includes(norm(g.subject)) || norm(g.subject).includes(h.split("|")[1])));
    if (!near) missing.set(k, g);
  }
  for (const g of missing.values()) {
    add({ area: "세부능력및특기사항", grade: g.grade, subject: g.subject }, { level: "확인", category: "세특 누락 의심", quote: g.subject, context: "",
      problem: "성적표에는 있지만 세부능력 및 특기사항을 찾지 못한 과목입니다. 세특은 모든 과목·모든 학생을 대상으로 입력합니다(수업 불참 시 사유 입력).", basis: "기재요령 p.117(현장점검 11-①)",
      fix: "PDF 추출 누락일 수 있으니 원본에서 확인하세요." });
  }

  const order = { 위반: 0, 주의: 1, 확인: 2 };
  const areaIdx = (a) => { const i = INSPECT_AREAS.indexOf(a); return i < 0 ? 99 : i; };
  return items.sort((a, b) => order[a.level] - order[b.level] || areaIdx(a.area) - areaIdx(b.area) || a.grade - b.grade);
}

// 독서활동상황: ‘도서명(저자)’ 형식만, 성향·감상 기재 불가, 같은 책 중복 확인
const readingSeen = new Map();
function inspectReading(e, add) {
  const t = e.text;
  if (/[『』「」《》〈〉<>“”"]/.test(t)) add(e, { level: "주의", category: "독서 기재 형식", quote: (t.match(/[『「《〈<“"][^』」》〉>”"]{0,30}[』」》〉>”"]?/) || [""])[0], context: ctx(t, t.search(/[『「《〈<“"]/), 10),
    problem: "독서활동상황은 ‘도서명(저자)’ 형식으로만 입력합니다.", basis: B.p157, fix: "겹낫표·꺾쇠·큰따옴표 대신 ‘도서명(저자)’ 형식으로 바꾸세요." });
  const prose = t.match(/[^,()]{4,}(?:함|임|음|됨|짐|하며|하고|였음|었음)(?=[.\s,]|$)/);
  if (prose) add(e, { level: "주의", category: "독서 성향·감상 기재", quote: prose[0].trim().slice(0, 50), context: "",
    problem: "독서활동상황에는 읽은 책의 제목과 저자만 기재하며, 독서 성향·감상 등은 기재하지 않습니다.", basis: B.p157, fix: "서술 문장을 지우고 ‘도서명(저자)’만 남기세요." });
  for (const m of t.matchAll(/([^,()]{2,60}?)\(([^()]{1,40})\)/g)) {
    const key = m[1].replace(/[\s'‘’]/g, "") + "|" + m[2].replace(/\s/g, "");
    const prev = readingSeen.get(key);
    if (prev && prev !== e.grade) add(e, { level: "확인", category: "독서 중복", quote: m[0].trim(), context: `${prev}학년에도 같은 책`,
      problem: "전체 학년 동안 같은 책을 중복 입력하려면 서로 다른 독서 증빙자료가 있어야 합니다.", basis: "기재요령 p.157(현장점검 12-③)", fix: "증빙자료가 다른지 확인하세요." });
    else readingSeen.set(key, e.grade);
  }
}
// 점검을 새로 돌릴 때마다 독서 중복 기록을 비운다
export function resetReadingMemo() { readingSeen.clear(); }
