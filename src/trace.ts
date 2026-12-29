// 상담이 어느 단계에서 느리거나 실패했는지 남기는 기록. 이 컴퓨터의 SQLite 파일에만 쓰고 밖으로 보내지 않는다.
// 이름은 OpenTelemetry GenAI 의미 규약을 따르고 trace-names.ts에 모아 둔다. 거기 Attributes에 있는 것만 남길 수 있다.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { AGENT_NAME, CHAT, CONVERSATION, DOCUMENTS, ERROR_TYPE, OPERATION, OUTCOME, PROVIDER, REQUEST_MODEL, RESPONSE_ID, RESPONSE_MODEL, RETRIEVAL, SOURCE, START_PROCESS, TOOL, TOOL_CALL_ID, TOOL_NAME, TURN, type Attributes } from "./trace-names.ts";

export type Span = { traceId: string; spanId: string; parentId: string | null; name: string; kind: "INTERNAL" | "CLIENT"; start: number; ms: number; attributes: Attributes };
export type ConversationSummary = { id: string; start: number; turns: number; ms: number; errors: number };

/** 시작한 때(벽시계)와 걸린 시간을 잴 시계 */
type Mark = { at: number; clock: number };
export const mark = (): Mark => ({ at: Date.now(), clock: performance.now() });
const newSpanId = (): string => randomBytes(8).toString("hex");
/** 도구 호출 번호로 정한다. 상담 서버와 MCP 서버는 다른 프로세스지만, 같은 번호를 받으므로 검색이 어느 도구 밑인지 서로 묻지 않고 안다. */
const toolSpanId = (callId: string): string => createHash("sha256").update(callId).digest("hex").slice(0, 16);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS spans (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, start_ms INTEGER NOT NULL, duration_ms REAL NOT NULL, attributes TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS spans_trace ON spans (trace_id);`;

/** 어떤 오류도 밖으로 던지지 않는다. 기록이 안 되면 그 기록만 버리고 상담은 그대로 간다. */
export class Tracer {
  readonly path: string;
  #db: DatabaseSync | undefined;
  #waiting: Span[] = [];
  #warned = false;

  constructor(path: string) {
    this.path = path;
    try {
      this.#db = new DatabaseSync(path);
      // 다른 프로세스가 잡고 있으면 0.02초만 기다린다. 기다리는 동안 다른 손님도 멈추기 때문이다
      this.#db.exec(`PRAGMA busy_timeout = 20; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${SCHEMA}`);
    } catch (error) {
      this.#warn(error);
      this.#db = undefined;
    }
  }

  /** 모아 두었다가 지금 하던 일이 끝난 바로 뒤에 한꺼번에 쓴다. */
  record(span: Omit<Span, "spanId"> & { spanId?: string }): void {
    if (!this.#db) return;
    if (!this.#waiting.length) setImmediate(() => this.flush());
    this.#waiting.push({ ...span, spanId: span.spanId ?? newSpanId() });
  }

  flush(): void {
    const spans = this.#waiting.splice(0);
    if (!this.#db || !spans.length) return;
    try {
      this.#db.exec("BEGIN IMMEDIATE");
      const insert = this.#db.prepare("INSERT INTO spans VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const s of spans) insert.run(s.traceId, s.spanId, s.parentId, s.name, s.kind, s.start, s.ms, JSON.stringify(s.attributes));
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#warn(error);
      try { if (this.#db.isTransaction) this.#db.exec("ROLLBACK"); } catch { /* 되돌릴 것도 없음 */ }
    }
  }

  close(): void {
    this.flush();
    try { this.#db?.close(); } catch { /* 이미 닫힘 */ }
    this.#db = undefined;
  }

  #warn(error: unknown): void {
    if (!this.#warned) console.error(`상담 기록을 남기지 못했습니다(상담은 계속됩니다): ${(error as Error).message}`);
    this.#warned = true;
  }

  /** 최근 대화부터. shortcut: 100개까지만 보이고 오래된 기록을 지우지 않는다. 실제 손님을 받으면 보관 기간을 정한다. */
  conversations(): ConversationSummary[] {
    return (this.#db?.prepare(`
      SELECT trace_id AS id, min(start_ms) AS start, sum(name LIKE '${TURN}%') AS turns, sum(CASE WHEN name LIKE '${TURN}%' THEN duration_ms ELSE 0 END) AS ms,
        sum(name NOT LIKE '${TURN}%' AND json_extract(attributes, '$."${ERROR_TYPE}"') IS NOT NULL) AS errors
      FROM spans GROUP BY trace_id ORDER BY start DESC LIMIT 100`).all() ?? []) as ConversationSummary[];
  }

  spans(traceId: string): Span[] {
    return (this.#db?.prepare("SELECT * FROM spans WHERE trace_id = ? ORDER BY start_ms, rowid").all(traceId) ?? []).map((r) => ({
      traceId: String(r.trace_id), spanId: String(r.span_id), parentId: r.parent_id === null ? null : String(r.parent_id), name: String(r.name), kind: r.kind as Span["kind"],
      start: Number(r.start_ms), ms: Number(r.duration_ms), attributes: JSON.parse(String(r.attributes)) as Attributes,
    }));
  }
}

const AGENT = "pogeun-support";
const failure = (errorType: string | undefined): Attributes => (errorType ? { [ERROR_TYPE]: errorType } : {});

/** 어느 대화에 적을지. MCP 서버와 고객 화면 쪽은 이것만 안다. */
export type TraceTarget = { readonly tracer: Tracer; readonly id: string };

/** 검색 한 번. 찾은 말은 남기지 않고 모델에게 준 문서 번호만 남긴다. callId는 이 검색을 부른 도구 호출 번호다. */
export function recordRetrieval(to: TraceTarget | undefined, callId: unknown, source: "faq" | "docs", from: Mark, found: { id: string }[] | Error): void {
  to?.tracer.record({
    traceId: to.id, parentId: typeof callId === "string" ? toolSpanId(callId) : null, name: RETRIEVAL, kind: "INTERNAL", start: from.at, ms: performance.now() - from.clock,
    attributes: { [OPERATION]: RETRIEVAL, [SOURCE]: source,
      ...(found instanceof Error ? failure((found as NodeJS.ErrnoException).code ?? "search_failed") : { [DOCUMENTS]: found.map(({ id }) => ({ id })) }) },
  });
}

/** 고객이 화면에서 확정을 눌렀다. 모델을 거치지 않으므로 어느 답에도 속하지 않는다. */
export function recordConfirm(to: TraceTarget | undefined, from: Mark, errorType?: string): void {
  to?.tracer.record({ traceId: to.id, parentId: null, name: `${TOOL} confirm_request`, kind: "INTERNAL", start: from.at, ms: performance.now() - from.clock, attributes: { [OPERATION]: TOOL, [CONVERSATION]: to.id, [TOOL_NAME]: "confirm_request", ...failure(errorType) } });
}

/**
 * 대화 하나. 대화 = trace 하나이고, 손님 말 한 번 = invoke_agent 하나다.
 * claude -p가 내보내는 줄이 언제 왔는지로 재므로, 모델 호출에는 Claude Code가 쓴 시간도 들어 있다.
 */
export class ConversationTrace implements TraceTarget {
  readonly tracer: Tracer;
  readonly id = randomUUID().replaceAll("-", "");
  readonly #model: string;
  #turn: { spanId: string; from: Mark } | undefined;
  #starting = true; // 첫 답에서는 claude와 MCP 서버가 켜지는 시간을 따로 센다
  #asked: Mark | undefined; // 모델의 대답을 기다리기 시작한 때
  #chat: { id: string; model: string; from: Mark; end: number } | undefined;
  readonly #tools = new Map<string, { name: string; from: Mark }>();

  constructor(tracer: Tracer, model: string) {
    this.tracer = tracer;
    this.#model = model;
  }

  turn(): void {
    const from = mark();
    this.#turn = { spanId: newSpanId(), from };
    this.#asked = from;
  }

  /** claude가 켜졌다. 답마다 오지만 처음 것만 본다. */
  ready(): void {
    if (!this.#starting || !this.#asked) return;
    this.#step(START_PROCESS, this.#asked, performance.now(), {});
    this.#starting = false;
    this.#asked = mark();
  }

  /** 모델이 한 토막을 냈다. 번호가 같으면 같은 호출이 이어지는 것이다. */
  answer(id: string, model: string): void {
    if (this.#chat?.id !== id) {
      this.#endChat();
      this.#chat = { id, model, from: this.#asked ?? mark(), end: 0 };
      this.#asked = undefined;
    }
    this.#chat!.end = performance.now();
  }

  toolCall(callId: string, name: string): void { this.#tools.set(callId, { name, from: mark() }); }

  toolResult(callId: string, isError: boolean, outcome?: string): void {
    this.#endTool(callId, isError ? "tool_error" : undefined, outcome);
    if (!this.#tools.size) this.#asked = mark();
  }

  /** 답이 끝났다. 실패했으면 그때 끝나지 않은 단계(도구, 기다리던 모델, 답하던 모델 순서로)를 실패로 적는다. */
  end(errorType?: string): void {
    if (!this.#turn) return;
    if (errorType && !this.#tools.size) {
      if (this.#asked) {
        if (this.#starting) this.#step(START_PROCESS, this.#asked, performance.now(), failure(errorType));
        else this.#modelCall(this.#asked, performance.now(), failure(errorType));
      } else if (this.#chat) this.#endChat(errorType);
    }
    this.#endChat();
    for (const callId of [...this.#tools.keys()]) this.#endTool(callId, errorType ?? "no_result");
    const { spanId, from } = this.#turn;
    this.#turn = this.#asked = undefined;
    this.tracer.record({ traceId: this.id, spanId, parentId: null, name: `${TURN} ${AGENT}`, kind: "INTERNAL", start: from.at, ms: performance.now() - from.clock, attributes: { [OPERATION]: TURN, [CONVERSATION]: this.id, [AGENT_NAME]: AGENT, ...failure(errorType) } });
  }

  #step(name: string, from: Mark, end: number, attributes: Attributes, more: { kind?: Span["kind"]; spanId?: string } = {}): void {
    this.tracer.record({ traceId: this.id, parentId: this.#turn?.spanId ?? null, name, kind: "INTERNAL", start: from.at, ms: end - from.clock, attributes, ...more });
  }

  #modelCall(from: Mark, end: number, attributes: Attributes): void {
    this.#step(`${CHAT} ${this.#model}`, from, end, { [OPERATION]: CHAT, [CONVERSATION]: this.id, [PROVIDER]: "anthropic", [REQUEST_MODEL]: this.#model, ...attributes }, { kind: "CLIENT" });
  }

  #endChat(errorType?: string): void {
    if (this.#chat) this.#modelCall(this.#chat.from, errorType ? performance.now() : this.#chat.end, { [RESPONSE_MODEL]: this.#chat.model, [RESPONSE_ID]: this.#chat.id, ...failure(errorType) });
    this.#chat = undefined;
  }

  #endTool(callId: string, errorType?: string, outcome?: string): void {
    const tool = this.#tools.get(callId);
    if (!tool) return;
    this.#tools.delete(callId);
    this.#step(`${TOOL} ${tool.name}`, tool.from, performance.now(), { [OPERATION]: TOOL, [CONVERSATION]: this.id, [TOOL_NAME]: tool.name, [TOOL_CALL_ID]: callId, ...(outcome && { [OUTCOME]: outcome }), ...failure(errorType) }, { spanId: toolSpanId(callId) });
  }
}
