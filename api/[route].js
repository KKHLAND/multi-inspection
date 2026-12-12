// Vercel 서버리스 함수: /api/health, /api/test-key, /api/gemini-models, /api/inspect(스트리밍) 처리
import { handleApi } from "../lib/api.mjs";

export default function handler(req, res) {
  return handleApi(req, res);
}
