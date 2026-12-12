// Vercel 서버리스 함수: /api/mcp (2026 고등학교 생기부 점검 Streamable HTTP MCP 엔드포인트)
// @google/genai 등 AI SDK를 불러오지 않아 콜드 스타트가 빠르고 API 키 없이 즉시 동작한다.
import { handleMcpHttp } from "../lib/mcp-server.mjs";

export default function handler(req, res) {
  return handleMcpHttp(req, res);
}
