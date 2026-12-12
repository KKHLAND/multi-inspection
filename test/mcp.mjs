// 2026 고등학교 생기부 점검 MCP 서버 통합 테스트 (stdio 프로세스 + Streamable HTTP 엔드포인트)
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleMcpHttp, LATEST_PROTOCOL_VERSION } from "../lib/mcp-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// 1) 로컬 stdio MCP 서버 프로세스 실제 통신 검증
async function testStdio() {
  const child = spawn(process.execPath, [path.join(root, "mcp/stdio.mjs")], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

  const responses = [];
  let buf = "";
  const waiters = [];
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.length) waiters.shift()(msg);
      else responses.push(msg);
    }
  });

  const nextResponse = () =>
    responses.length
      ? Promise.resolve(responses.shift())
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`stdio response timeout (stderr: ${stderr})`)), 5000);
          waiters.push((m) => { clearTimeout(timer); resolve(m); });
        });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");

  // initialize
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
  });
  const initRes = await nextResponse();
  assert.equal(initRes.id, 1);
  assert.equal(initRes.result.protocolVersion, LATEST_PROTOCOL_VERSION);
  assert.equal(initRes.result.serverInfo.name, "saenggibu-inspect-mcp");

  // notifications/initialized (응답 없어야 함)
  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  // tools/list
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const toolsRes = await nextResponse();
  assert.equal(toolsRes.id, 2);
  const toolNames = toolsRes.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    "inspect_saenggibu_text",
    "check_blind_violations",
    "check_english_abbreviations",
    "get_prohibited_rules",
    "check_neis_bytes",
  ]);

  // inspect_saenggibu_text: 과제형 수행평가 + R&E + YouTube + 개인정보 마스킹
  send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "inspect_saenggibu_text",
      arguments: {
        area: "세부능력및특기사항",
        subject: "통합과학",
        text: "과제형 수행평가로 R&E 보고서를 작성하고 YouTube 영상을 참고함. 연락처 010-1234-5678.",
      },
    },
  });
  const inspectRes = await nextResponse();
  assert.equal(inspectRes.id, 3);
  assert.ok(!inspectRes.result.isError);
  assert.ok(inspectRes.result.structuredContent.maskedPiiCount >= 1);
  assert.ok(!inspectRes.result.content[0].text.includes("010-1234-5678"));
  const inspectCats = new Set(inspectRes.result.structuredContent.items.map((x) => x.category));
  assert.ok(inspectCats.has("과제형 수행평가"));
  assert.ok(inspectCats.has("소논문·연구보고서"));
  assert.ok(inspectCats.has("상호·서비스명"));

  // check_blind_violations: OO고 + 교훈 + 과학고 + 남양주시 + 경기도교육청 + OO대학교
  send({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "check_blind_violations",
      arguments: {
        area: "자율활동",
        text: "OO고 축제와 본교의 교훈인 '성실'을 실천하며 과학고 기자재로 남양주시 소재 하천을 조사하고 경기도교육청 주최 행사 및 OO대학교 특강에 참여함.",
      },
    },
  });
  const blindRes = await nextResponse();
  assert.equal(blindRes.id, 4);
  const blindCats = new Set(blindRes.result.structuredContent.items.map((x) => x.category));
  assert.ok(blindCats.has("학교명"));
  assert.ok(blindCats.has("고교 블라인드(교훈·상징)"));
  assert.ok(blindCats.has("고교 블라인드(학교 유형)"));
  assert.ok(blindCats.has("고교 블라인드(지역·지자체)"));
  assert.ok(blindCats.has("대학명"));

  // check_english_abbreviations: AI/GPS/MRI/cm/kg 허용, YouTube/Instagram 금지, CRISPR 주의
  send({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: {
      name: "check_english_abbreviations",
      arguments: {
        text: "AI, DNA, LED, GPS, MRI와 15cm, 2kg, 5m를 활용하고 YouTube, Instagram, CRISPR을 비교함.",
      },
    },
  });
  const enRes = await nextResponse();
  assert.equal(enRes.id, 5);
  const allowedTokens = new Set(enRes.result.structuredContent.allowed.map((x) => x.token));
  for (const ok of ["AI", "DNA", "LED", "GPS", "MRI", "cm", "kg", "m"]) {
    assert.ok(allowedTokens.has(ok), `expected ${ok} allowed`);
  }
  const prohibitedTokens = new Set(enRes.result.structuredContent.prohibited.map((x) => x.token));
  assert.ok(prohibitedTokens.has("YouTube") && prohibitedTokens.has("Instagram"));
  const cautionTokens = new Set(enRes.result.structuredContent.caution.map((x) => x.token));
  assert.ok(cautionTokens.has("CRISPR"));

  // get_prohibited_rules: topic & keyword search
  send({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "get_prohibited_rules", arguments: { topic: "blind_rules", query: "남양주시" } },
  });
  const rulesRes = await nextResponse();
  assert.equal(rulesRes.id, 6);
  assert.ok(rulesRes.result.content[0].text.includes("남양주시"));

  // check_neis_bytes
  send({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "check_neis_bytes", arguments: { area: "행동특성및종합의견", text: "가".repeat(301) } },
  });
  const bytesRes = await nextResponse();
  assert.equal(bytesRes.id, 7);
  assert.equal(bytesRes.result.structuredContent.bytes, 903);
  assert.equal(bytesRes.result.structuredContent.maxBytes, 900);
  assert.equal(bytesRes.result.structuredContent.exceeded, true);

  // resources/list & resources/read
  send({ jsonrpc: "2.0", id: 8, method: "resources/list" });
  const rList = await nextResponse();
  assert.equal(rList.result.resources.length, 3);
  send({ jsonrpc: "2.0", id: 9, method: "resources/read", params: { uri: "saenggibu://rules/blind-examples" } });
  const rRead = await nextResponse();
  assert.ok(rRead.result.contents[0].text.includes("경기도교육청"));

  // prompts/list & prompts/get
  send({ jsonrpc: "2.0", id: 10, method: "prompts/list" });
  const pList = await nextResponse();
  assert.equal(pList.result.prompts.length, 2);
  send({
    jsonrpc: "2.0",
    id: 11,
    method: "prompts/get",
    params: { name: "blind_check_review", arguments: { text: "OO고 축제에 참여함." } },
  });
  const pGet = await nextResponse();
  assert.ok(pGet.result.messages[0].content.text.includes("OO고 축제"));

  child.stdin.end();
  await new Promise((resolve) => child.on("close", resolve));
  assert.equal(stderr, "", `unexpected stderr: ${stderr}`);
}

// 2) Streamable HTTP (/api/mcp) 엔드포인트 검증
async function testHttp() {
  const server = http.createServer((req, res) => handleMcpHttp(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/mcp`;

  try {
    // OPTIONS CORS preflight
    const opt = await fetch(baseUrl, { method: "OPTIONS" });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get("access-control-allow-origin"), "*");

    // GET -> 405 Method Not Allowed (stateless Streamable HTTP spec)
    const get = await fetch(baseUrl, { method: "GET" });
    assert.equal(get.status, 405);

    // POST initialize
    const init = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
    });
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("mcp-protocol-version"), LATEST_PROTOCOL_VERSION);
    const initJson = await init.json();
    assert.equal(initJson.result.serverInfo.name, "saenggibu-inspect-mcp");

    // POST notification -> 202 Accepted
    const notif = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(notif.status, 202);

    // POST tools/call (API 키 없이 정상 동작)
    const call = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "check_blind_violations",
          arguments: { text: "기숙사 생활을 하며 경기도교육청 프로그램에 참여함." },
        },
      }),
    });
    assert.equal(call.status, 200);
    const callJson = await call.json();
    assert.equal(callJson.result.structuredContent.summary.위반, 2);

    // POST invalid JSON -> 400 + -32700
    const bad = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    assert.equal(bad.status, 400);
    const badJson = await bad.json();
    assert.equal(badJson.error.code, -32700);
  } finally {
    server.close();
  }
}

await testStdio();
await testHttp();
console.log("mcp test (stdio + Streamable HTTP): PASS");
