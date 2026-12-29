// 기록에 쓰는 이름은 모두 여기에 있다. 규약이 바뀌면 이 파일만 고친다.
// OpenTelemetry GenAI 의미 규약 v0.1.0(2026-11-21). 아직 Development라 이름이 바뀔 수 있다. 2026-12-30에 확인함.
//   https://github.com/open-telemetry/semantic-conventions-genai/tree/v0.1.0/docs/gen-ai
export const OPERATION = "gen_ai.operation.name";
export const PROVIDER = "gen_ai.provider.name";
export const CONVERSATION = "gen_ai.conversation.id";
export const AGENT_NAME = "gen_ai.agent.name";
export const REQUEST_MODEL = "gen_ai.request.model";
export const RESPONSE_MODEL = "gen_ai.response.model";
export const RESPONSE_ID = "gen_ai.response.id";
export const TOOL_NAME = "gen_ai.tool.name";
export const TOOL_CALL_ID = "gen_ai.tool.call.id";
export const DOCUMENTS = "gen_ai.retrieval.documents";
export const ERROR_TYPE = "error.type"; // 이것만 정식(Stable)
export const TURN = "invoke_agent", CHAT = "chat", TOOL = "execute_tool", RETRIEVAL = "retrieval";
// 규약에 없어 이 가게가 붙인 이름
export const SOURCE = "shop.retrieval.source";
export const OUTCOME = "shop.request.outcome";
export const START_PROCESS = "start_process";

/** 남길 수 있는 것 전부. 손님이 쓴 글, AI의 답, 도구에 넣은 값과 결과, 오류 문장은 넣을 자리가 없다. */
export type Attributes = {
  [OPERATION]?: typeof TURN | typeof CHAT | typeof TOOL | typeof RETRIEVAL;
  [PROVIDER]?: "anthropic";
  [CONVERSATION]?: string;
  [AGENT_NAME]?: string;
  [REQUEST_MODEL]?: string;
  [RESPONSE_MODEL]?: string;
  [RESPONSE_ID]?: string;
  [TOOL_NAME]?: string;
  [TOOL_CALL_ID]?: string;
  [DOCUMENTS]?: { id: string }[]; // 문서 번호만
  [ERROR_TYPE]?: string;
  [SOURCE]?: "faq" | "docs";
  [OUTCOME]?: string; // ok, need_info, denied, human
};
