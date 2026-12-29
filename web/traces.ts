import "./base.css";
import "./results.css";
import "./traces.css";
import type { ConversationSummary, Span } from "../src/trace.ts";
import { CHAT, DOCUMENTS, ERROR_TYPE, OPERATION, OUTCOME, RETRIEVAL, SOURCE, TOOL, TOOL_NAME, TURN } from "../src/trace-names.ts";
import { h } from "./shared.ts";

const TOOL_TEXT: Record<string, string> = { search_faq: "정책 찾기", search_docs: "문서 찾기", calc_date: "날짜 계산", calc_amount: "금액 계산", lookup_orders: "주문 보기", quote_shipping: "배송비 계산", request_cancel: "취소 신청서 열기", request_return: "반품·교환 신청서 열기", confirm_request: "고객이 신청 확정" };
const WHY: Record<string, string> = { timeout: "90초 안에 끝나지 않음", process_exit: "상담 모델 프로그램이 꺼짐", model_error: "모델이 오류를 돌려줌", tool_error: "도구가 오류를 돌려줌", no_result: "도구 결과가 오지 않음", refused: "규정이나 금액이 맞지 않아 접수하지 않음", exception: "접수하다 오류가 남" };
const OUTCOME_TEXT: Record<string, string> = { ok: "확정할 수 있음", need_info: "빠진 내용을 고객이 골라야 함", denied: "규정상 안 됨", human: "상담원이 정해야 함" };
const list = document.getElementById("list")!;
const detail = document.getElementById("detail")!;

const seconds = (ms: number): string => (ms < 100 ? `${ms < 10 ? ms.toFixed(1) : Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}초`);
const when = (ms: number): string => new Date(ms).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const isTurn = (s: Span): boolean => s.attributes[OPERATION] === TURN;
async function read<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(String(response.status));
  return await response.json() as T;
}

function label(s: Span): string {
  const a = s.attributes;
  if (a[OPERATION] === CHAT) return "모델 호출";
  if (a[OPERATION] === RETRIEVAL) return a[SOURCE] === "faq" ? "검색: 가게 안내" : "검색: 가게 문서";
  if (a[OPERATION] === TOOL) return `도구: ${TOOL_TEXT[a[TOOL_NAME]!] ?? "모르는 도구"}`;
  return "상담 모델 켜기";
}

/** 단계 하나. 막대는 눈으로 보는 것이고, 같은 내용이 글로도 있다. */
function step(s: Span, turn: { start: number; ms: number }, slowest: boolean): HTMLElement {
  const a = s.attributes;
  const from = Math.min(Math.max(s.start - turn.start, 0), turn.ms);
  const fill = h("i");
  fill.style.marginLeft = `min(${(from / turn.ms) * 100}%, 100% - 3px)`;
  fill.style.width = `${(Math.min(s.ms, turn.ms - from) / turn.ms) * 100}%`;
  const track = h("span", { className: "track" }, fill);
  track.setAttribute("aria-hidden", "true");
  const error = a[ERROR_TYPE];
  const documents = a[DOCUMENTS];
  return h("li", { className: `step${s.name === RETRIEVAL ? " child" : ""}${slowest ? " slowest" : ""}${error ? " failed" : ""}` },
    h("b", {}, label(s)), track, h("span", { className: "time" }, seconds(s.ms)),
    slowest && h("small", {}, "이 답에서 가장 오래 걸린 단계"),
    error !== undefined && h("small", { className: "why" }, `실패: ${s.name === RETRIEVAL ? `문서 검색이 답하지 못함(${error})` : WHY[error] ?? `알 수 없는 오류(${error})`}`),
    documents && h("small", {}, documents.length ? `모델에게 준 ${a[SOURCE] === "faq" ? "안내" : "문서"}: ${documents.map((d) => d.id).join(", ")}` : "찾은 것이 없음"),
    a[OUTCOME] !== undefined && h("small", {}, `신청서 판정: ${OUTCOME_TEXT[a[OUTCOME]] ?? a[OUTCOME]}`));
}

// 글머리표를 숨긴 목록도 화면 낭독기가 목록으로 읽게 한다
const steps = (items: HTMLElement[]): HTMLElement => h("ol", { role: "list" }, ...items);

function turnView(turn: Span, n: number, spans: Span[]): HTMLElement {
  const found = spans.filter((s) => s.parentId === turn.spanId).flatMap((s) => [s, ...spans.filter((c) => c.parentId === s.spanId)]);
  const longest = found.reduce<Span | undefined>((a, b) => (a && a.ms >= b.ms ? a : b), undefined);
  return h("section", { className: "turn" },
    h("h3", {}, `${n}번째 답, ${seconds(turn.ms)}${turn.attributes[ERROR_TYPE] ? ", 답하지 못함" : ""}`),
    steps(found.map((s) => step(s, turn, s === longest))));
}

/** 답이 끝나기 전이거나 서버가 갑자기 꺼져, 답 전체의 기록이 없는 단계들 */
function unfinished(spans: Span[]): HTMLElement[] {
  const known = new Set(spans.map((s) => s.spanId));
  const loose = spans.filter((s) => s.parentId !== null && !known.has(s.parentId));
  if (!loose.length) return [];
  const start = loose[0]!.start;
  const all = { start, ms: Math.max(...loose.map((s) => s.start - start + s.ms)) };
  return [h("section", { className: "turn" }, h("h3", {}, "끝까지 기록되지 않은 답"), steps(loose.flatMap((s) => [s, ...spans.filter((c) => c.parentId === s.spanId)]).map((s) => step(s, all, false))))];
}

function show(id: string, spans: Span[]): void {
  let n = 0;
  const title = h("h2", { id: "detail-title", tabIndex: -1 }, spans[0] ? `${when(spans[0].start)}에 시작한 대화` : "대화를 찾을 수 없어요");
  detail.replaceChildren(title,
    h("p", { className: "note" }, `기록 번호 ${id.slice(0, 8)}. 검색에 나온 번호는 모델에게 준 것이고, 그중 무엇을 보고 답했는지는 알 수 없어요.`),
    ...spans.filter((s) => s.parentId === null).map((s) => (isTurn(s) ? turnView(s, ++n, spans) : h("section", { className: "turn" }, h("h3", {}, "답과 답 사이"), steps([step(s, s, false)])))),
    ...unfinished(spans));
}

async function open(focus: boolean): Promise<void> {
  const id = location.hash.slice(1);
  if (!id) return;
  for (const a of list.querySelectorAll("a")) if (a.hash.slice(1) === id) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
  try {
    const spans = await read<Span[]>(`/traces/${encodeURIComponent(id)}.json`);
    if (location.hash.slice(1) !== id) return; // 그 사이 다른 대화를 골랐다
    show(id, spans);
    if (focus) document.getElementById("detail-title")!.focus();
  } catch { problem(); }
}
const problem = (): void => detail.replaceChildren(h("h2", { id: "detail-title" }, "기록을 읽지 못했어요"), h("p", { className: "problem" }, "서버 창의 오류를 확인해 주세요."));

try {
  const { on, conversations } = await read<{ on: boolean; conversations: ConversationSummary[] }>("/traces.json");
  list.append(...conversations.map((c) => h("li", {}, h("a", { href: `#${c.id}` }, when(c.start), h("small", {}, c.turns ? `답 ${c.turns}번, 모두 ${seconds(c.ms)}` : "끝까지 기록되지 않은 답만 있음"), c.errors > 0 && h("span", { className: "mark fail" }, `실패한 단계 ${c.errors}`)))));
  detail.append(h("h2", { id: "detail-title" }, conversations.length ? "대화를 골라 주세요" : on ? "아직 기록이 없어요" : "기록이 꺼져 있어요"),
    h("p", { className: "note" }, conversations.length ? "최근 대화가 위에 있어요. 100개까지 보여요." : on ? "상담 화면에서 말을 걸면 여기에 쌓여요. 새로고침하면 보여요." : "TRACE_DB=off 없이 서버를 다시 켜면 남아요."));
  window.addEventListener("hashchange", () => void open(true));
  await open(false);
} catch { problem(); }
