# 생기부 다중 점검 Lab

담임 교사가 여러 명의 학교생활기록부 PDF(파일명은 학생 번호 숫자로 지정)를 한 번에 올려 **2026학년도 기재요령 규칙 점검**과 **Gemini AI 정밀 점검**을 수행하고, 학급 요약표·학생별 점검 결과·통합 엑셀(.xlsx)·인쇄 리포트를 작성하는 웹앱입니다.

[KKHLAND/interview-gen](https://github.com/KKHLAND/interview-gen)의 생기부 점검 엔진과 개인정보 보호 원칙, 디자인 시스템을 그대로 유지하면서 담임 교사용 다중 검사 워크플로우에 맞게 분리·확장했습니다.

## 주요 기능

- **다중 파일 업로드 & 번호 자동 정렬**
  - 여러 명의 생기부 PDF(또는 이 앱에서 저장한 엑셀·MD·JSON)를 한꺼번에 끌어다 놓거나 선택해 업로드합니다.
  - 업로드 전 파일명을 **학생 번호(숫자)** 로 지정하도록 안내합니다(예: `1.pdf`, `2.pdf`, `15.pdf`, `20301.pdf`, `2-3-01.pdf`).
  - 파일명에 이름 등 문자가 섞여 있어도 개인정보 보호를 위해 자동으로 숫자만 남기거나 익명 번호(`미지정 #1`)로 가립니다.
  - 작업 화면에서 학생 파일을 추가로 올리거나, 학생 번호를 숫자로 수정할 수 있습니다.
- **규칙 점검(즉시·무료·키 불필요)** — `public/inspect-rules.js`
  - 업로드 즉시 모든 학생의 기록을 2026학년도 학교생활기록부 기재요령(고등학교)·현장점검 도움자료·학교 표현 규정·2차 연수 기준으로 점검합니다.
  - 공인어학·인증시험, 대회·수상, 모의고사, 논문·출간·특허, 해외 활동, 자격증, 부모 지위·장학금, 사교육, MOOC·방과후, 대학명·학교명·상호명(일반 명칭 치환 제안)·기관명·강사명, 출결 질병명, 과장된 표현·부정 표현·추측·감상 종결, 영역 간 중복 문장, 헌혈 '적십자사', 영문·나이스 입력 불가 특수문자·'~다.' 종결, 맞춤법·띄어쓰기·단어 반복·문장부호 오류, 글자 수(2026 기준), 세특 누락, 독서 형식·중복 등을 찾아냅니다.
- **AI 정밀 점검(Gemini · 순차 일괄 실행)** — `/api/inspect`, `lib/inspect-guide.mjs`
  - 전체 학생, 미점검 학생, 선택한 학생, 또는 개별 학생 단위로 AI 정밀 점검을 실행합니다.
  - 스트리밍 진행률을 실시간으로 보여 주며, 언제든 중지할 수 있고 이미 끝난 학생의 결과는 유지됩니다.
  - 규칙으로 못 잡는 문맥상 문제(돌려 쓴 대회·수상, 과장·단순 나열, 학생이 쓴 듯한 문장, 영역 부적합)와 오타·맞춤법·어법·비문을 찾으며, 규칙 점검에서 이미 찾은 항목은 중복 적지 않습니다.
  - **완성 문장 대필 금지 원칙**: 기재요령에 따라 수정은 방향과 용어 치환·오탈자 교정만 제시합니다.
- **공통 점검 설정**
  - **추가 점검 지침**: 선생님이 특별히 요청하는 지침을 적으면 모든 학생의 AI 정밀 점검에 함께 전달됩니다(브라우저 저장).
  - **학교 고유 명칭 금지어**: `금지어 => 바꿀 말` 형식으로 학교명·축제명 등을 지정하면 전체 학생 규칙 점검에 즉시 반영됩니다.
- **학급 통합 보기 & 내보내기**
  - **학급 요약**: 학생 번호별 위반/주의/확인/처리 완료/AI 총평 현황표, 필터·정렬·선택 실행.
  - **전체 지적**: 학급 전체 지적 항목을 학생 번호 배지와 함께 통합 필터링·검색·원문 확인·처리 완료 체크.
  - **학생별 점검 / 추출 데이터**: 학생별 상세 점검 카드, 원문 강조 보기, MD/JSON 편집 및 AI 전송 텍스트 직접 수정.
  - **통합 엑셀(.xlsx)**: `학급요약` + `전체점검결과` + `학생별 시트`를 한 번에 내보냅니다. 개별 학생 엑셀과 A4 인쇄·PDF 저장도 지원합니다.

## 개인정보 보호 설계

1. **파일 원본은 서버로 올라가지 않습니다.** 모든 PDF·엑셀·MD·JSON은 브라우저 안에서 직접 읽습니다.
2. **파일명은 숫자로만 표시합니다.** 이름 등 문자가 포함된 파일명은 화면·결과·엑셀에 노출하지 않으며, 파일명·번호는 AI 서버로 전송하지 않습니다.
3. **점검에 필요한 영역만 읽습니다.** 자율·동아리·진로활동, 교과 성적(세특 누락 확인용, AI 미전송), 세부능력 및 특기사항, 행동특성 및 종합의견, 출결상황 특기사항, 독서활동상황만 읽고 인적·학적사항, 수상, 자격증, 학교폭력, 봉사 영역은 건너뜁니다.
4. **머리말·꼬리말을 좌표로 버립니다.** 각 페이지 하단의 성명·반·번호·학교명·출력 정보는 파싱 전에 위치 기준으로 제외합니다.
5. **2중 마스킹.** 주민번호·전화·이메일·주소·학교명 패턴을 브라우저(`parser.js`)와 서버(`lib/api.mjs`)에서 한 번씩 더 가립니다.
6. **저장하지 않습니다.** 서버는 요청 본문과 API 키를 저장하거나 로그로 남기지 않습니다. 결과는 탭 메모리에만 있습니다.

> ⚠️ Gemini **무료 등급** 키를 쓰면 Google이 입력을 서비스 개선에 활용할 수 있고 다중 점검 시 사용량 한도(429)에 걸릴 수 있습니다. 실제 학생 자료를 다룰 때는 **결제(유료) 등급** 키를 권장합니다.

## 실행

```bash
npm install
npm start                # http://localhost:5178
```

- Node.js 20 이상이 필요합니다. 외부 의존성은 `@google/genai`, `pdfjs-dist` 두 개입니다.
- 브라우저 오른쪽 위 **‘API 설정’**에서 Gemini API 키를 등록하거나 `.env`의 `GEMINI_API_KEY`를 설정해 사용할 수 있습니다.
- 규칙 점검은 API 키 없이 바로 사용할 수 있습니다.

## 테스트

```bash
npm run test:inspect
npm run test:mcp
node test/parse-sample.mjs <생기부.pdf> 학생이름,학교명,담임이름
```

## MCP 서버 (2026 생기부 기재 금지 · 블라인드 원칙 점검)

Claude Desktop, Cursor, Antigravity, Claude Code 등 MCP 지원 클라이언트에서 **2026학년도 고등학교 생기부 기재 금지 항목 · 대입 블라인드 원칙 · 영어 약자 기준 · NEIS 바이트**를 바로 점검할 수 있습니다. 외부 MCP 패키지 의존성과 API 키 없이 즉시 동작합니다.

### 제공 도구 (Tools)
- `inspect_saenggibu_text`: 생기부 문장/영역 종합 점검 (개인정보 자동 마스킹, 위반/주의/확인 분류, 수정 방향 제시 — 완성 문장 대필 금지)
- `check_blind_violations`: 대입 블라인드 원칙 위반(교명·교훈·교표·교목·학교 유형·기숙사·지역명·지자체·지역 교육청·특정 대학/기관) 집중 점검
- `check_english_abbreviations`: 영어 약자·과학/수학 단위 허용 여부, 상호명·브랜드명 금지, 전공자용 전문 약어 판별
- `get_prohibited_rules`: 2026 기재 금지 항목·강화 작성 원칙(AI 문구·학생 초안·과제형 수행평가)·블라인드 사례표·우회 표현 팁 주제별/키워드별 조회
- `check_neis_bytes`: 2026 NEIS 기준 영역별 바이트·글자 수 초과 여부 계산

### 제공 리소스 · 프롬프트 (Resources & Prompts)
- Resources: `saenggibu://rules/2026-guide`, `saenggibu://rules/blind-examples`, `saenggibu://rules/english-abbreviations`
- Prompts: `inspect_saenggibu_deep`, `blind_check_review`

### 연결 방법 1: 로컬 stdio (Claude Desktop · Cursor · Antigravity · Claude Code)

```json
{
  "mcpServers": {
    "saenggibu-inspect": {
      "command": "node",
      "args": ["/절대경로/multi-inspection/mcp/stdio.mjs"]
    }
  }
}
```

### 연결 방법 2: 원격 Streamable HTTP (Vercel 배포 / 로컬 서버)

Vercel 배포 후 `https://<배포-도메인>/api/mcp` (로컬 실행 시 `http://localhost:5178/api/mcp`)를 Streamable HTTP MCP 서버 URL로 등록합니다.

```json
{
  "mcpServers": {
    "saenggibu-inspect": {
      "url": "https://<배포-도메인>/api/mcp"
    }
  }
}
```

## 구조

```text
server.mjs               로컬 정적 파일 + /api/* 서버
api/mcp.js               Vercel 서버리스 함수: /api/mcp (Streamable HTTP MCP 엔드포인트)
api/[route].js           Vercel 서버리스 함수 진입점
mcp/stdio.mjs            로컬 stdio MCP 서버 진입점 (Claude Desktop·Cursor·Antigravity용)
lib/mcp-server.mjs       MCP 서버 코어 (JSON-RPC 2.0, 5개 도구·3개 리소스·2개 프롬프트)
lib/api.mjs              Gemini AI 프록시 (/api/health, /api/test-key, /api/gemini-models, /api/inspect[스트리밍], /api/mcp)
lib/inspect-guide.mjs    AI 정밀 점검 기준 (2026 기재요령·현장점검·대입 블라인드·학교 표현 규정·2차 연수)
public/index.html        다중 점검 화면 구조
public/app.css           디자인 (원본 라이트/다크 토큰, 반응형, 인쇄용)
public/app.js            다중 업로드·순차 AI 큐·학급 요약·전체 지적·학생별 점검·통합 엑셀/인쇄
public/student-id.js     파일명 숫자 정규화 · 이름 자동 가림 · 자연 숫자 정렬 (브라우저/Node 공용)
public/parser.js         좌표 기반 생기부 PDF 파서 + 개인정보 1차 마스킹 (브라우저/Node 공용)
public/inspect-rules.js  2026 기재요령 규칙 점검 엔진 (브라우저/Node 공용)
public/ocr.js            스캔 PDF 브라우저 내 OCR (tesseract.js)
public/formats.js        추출 데이터 ↔ MD·JSON·엑셀 변환 (브라우저/Node 공용)
scripts/copy-vendor.mjs  Vercel 배포용 pdf.js 복사 스크립트
test/                    파서 개인정보 점검 · 다중 점검 · MCP(stdio/HTTP) 통합 테스트
```
