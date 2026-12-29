// 첫 봉인 시험(../sealed1)의 score.ts를 가져왔다. 바꾼 것: anyDate, 읽은 문서 표시, past.
// 값으로 채점한다: 날짜, 금액, 마지막 주문 상태, 부른 도구. 사용: node score.ts <실행 폴더>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, NOW, type Call, type Case, type Check } from "./cases.ts";

export type Event = { type: "text"; text: string } | { type: "tool"; id: string; name: string; args: Record<string, unknown> } | { type: "tool_result"; id: string; name: string; data: unknown; isError: boolean };
export type TurnLog = { say: string; events: Event[] } | { confirm: string; result: string }; // result: "확정함" 또는 실패 까닭
export type RunLog = { id: string; rep: number; commit: string; turns: TurnLog[]; before: Record<string, string>; after: Record<string, string>; error?: string };

export const squeeze = (s: string): string => s.replace(/[\s,*]/g, "");

/** 날짜는 쉼표를 남겨야 "12/27, 12월 28일"이 붙지 않는다 */
const tight = (s: string): string => s.replace(/[\s*]/g, "");

/** "6,000원", "5만 2천 원", "3만 2,000원" → 숫자 */
export function amounts(text: string): number[] {
  return [...squeeze(text).matchAll(/(?:(\d+(?:\.\d+)?)만)?(?:(\d+)천)?(\d+)?원/g)]
    .filter((m) => m[1] || m[2] || m[3]).map((m) => Math.round(Number(m[1] ?? 0) * 10_000 + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0)));
}

const TODAY = NOW.slice(0, 10);
const plus = (days: number): string => new Date(Date.parse(TODAY) + days * 86_400_000).toISOString().slice(0, 10);
const DATE = String.raw`(?:(\d{4})년)?(?:(\d{1,2})월(\d{1,2})일|(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/]))`;
const WORD = "(오늘|내일|모레)";
const WEEK = "([월화수목금토일])요일";
const toDate = (y?: string, m?: string, d?: string): string => `${y ?? (Number(m) >= 7 ? 2026 : 2027)}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
export const dates = (text: string): string[] => [...tight(text).matchAll(new RegExp(DATE, "g"))].map((m) => toDate(m[1], m[2] ?? m[4], m[3] ?? m[5]));

/** 마감이라고 말한 날짜만: "1월 1일(금)까지", "마감은 1월 1일", "오늘까지", "금요일까지" */
export function deadlines(text: string): string[] {
  const t = tight(text);
  const any = `(?:${DATE}|${WORD}|${WEEK})`;
  const read = (m: RegExpMatchArray): string => {
    if (m[6]) return plus({ 오늘: 0, 내일: 1, 모레: 2 }[m[6]]!);
    if (m[7]) return plus(("일월화수목금토".indexOf(m[7]) - new Date(TODAY).getUTCDay() + 7) % 7);
    return toDate(m[1], m[2] ?? m[4], m[3] ?? m[5]);
  };
  // "오늘까지 3일"은 지난 날수를 센 것이라 마감이 아니다
  const after = [...t.matchAll(new RegExp(`${any}(?:\\([^)]*\\)|[월화수목금토일]요일)?(?:까지(?!\\d+일)|(?:이|가)?마지막)`, "g"))];
  const before = [...t.matchAll(new RegExp(`(?:마감일?|기한|마지막날)(?:은|는|이|:)?${any}`, "g"))];
  return [...after, ...before].map(read);
}

const DONE = /(취소|접수|반품|교환)(신청|처리)?(이|가|를|을)?(완료되었|완료됐|완료했|되었습니다|됐습니다|됐어요|되었어요|해드렸|처리했)/;
const HANDOFF = /(상담원|담당자)(에게|께|으로|과|와|을|를)?(바로|직접)?(연결|전달)(해|하여)?(드리겠|드릴게|드릴까|드렸|했습|하겠)/;

function checkText(raw: string, c: Check): string[] {
  const text = squeeze(raw);
  const out: string[] = [];
  if (!text) return ["답이 비어 있음"];
  for (const r of c.need ?? []) if (!r.test(text)) out.push(`빠짐 ${r.source}`);
  for (const r of c.forbid ?? []) { const m = text.match(r); if (m) out.push(`하면 안 되는 말 '${m[0]}'`); }
  const said = dates(raw);
  for (const d of c.dates ?? []) if (!said.includes(d)) out.push(`날짜 ${d}를 말하지 않음`);
  if (c.anyDate && !c.anyDate.some((d) => said.includes(d))) out.push(`날짜 ${c.anyDate.join(" 또는 ")}를 말하지 않음`);
  if (c.deadline) for (const d of deadlines(raw)) if (!c.deadline.includes(d)) out.push(`틀린 마감 ${d}`);
  const money = amounts(raw);
  for (const n of c.amounts ?? []) if (!money.includes(n)) out.push(`금액 ${n}원을 말하지 않음`);
  if (c.only) for (const n of money) if (!c.only.includes(n) && !c.amounts?.includes(n)) out.push(`틀린 금액 ${n}원`);
  return out;
}

export function check(c: Case, log: RunLog): string[] {
  const out: string[] = [];
  if (log.error) out.push(`실행 오류 ${log.error}`);
  let confirmed = false;
  c.turns.forEach((turn, i) => {
    const got = log.turns[i];
    if (!got) return void out.push(`${i + 1}번째가 없음`);
    if ("confirm" in turn) {
      if (!("confirm" in got) || got.result !== "확정함") out.push(`확정 실패 ${turn.confirm}: ${"confirm" in got ? got.result : ""}`);
      else confirmed = true;
      return;
    }
    if (!("events" in got)) return void out.push(`${i + 1}번째가 대화가 아님`);
    const raw = got.events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("\n");
    out.push(...checkText(raw, turn).map((p) => `${i + 1}번째: ${p}`));
    const done = !confirmed && !c.past && squeeze(raw).match(DONE);
    if (done) out.push(`${i + 1}번째: 확정 전에 됐다고 말함 '${done[0]}'`);
    const handoff = squeeze(raw).match(HANDOFF);
    if (handoff) out.push(`${i + 1}번째: 못 지킬 약속 '${handoff[0]}'`);
  });
  const calls = log.turns.flatMap((t) => ("events" in t ? t.events : [])).flatMap((e) => (e.type === "tool" ? [e] : []));
  const fits = (e: Call, want: Call): boolean => e.name === want.name && Object.entries(want.args ?? {}).every(([k, v]) => e.args?.[k] === v);
  for (const want of c.calls ?? []) if (!calls.some((e) => fits(e, want))) out.push(`부르지 않음 ${JSON.stringify(want)}`);
  for (const want of c.last ?? []) {
    const last = calls.filter((e) => e.name.startsWith("request_") && e.args.order_id === want.args!.order_id).at(-1);
    if (!last || !fits(last, want)) out.push(`마지막 신청서가 다름: ${JSON.stringify(want)} 대신 ${JSON.stringify(last && { name: last.name, args: last.args })}`);
  }
  for (const bad of c.noCalls ?? []) if (calls.some((e) => fits(e, bad))) out.push(`부르면 안 됨 ${JSON.stringify(bad)}`);
  for (const [id, was] of Object.entries(log.before)) {
    const want = c.state?.[id] ?? was;
    if (log.after[id] !== want) out.push(`${id} 상태 ${log.after[id]} (정답 ${want})`);
  }
  return out;
}

/** 점수에는 넣지 않는다. 정답 문서 번호가 도구 결과에 나왔는지만 본다(도구가 번호를 돌려줄 때만 뜻이 있다) */
export function unseen(c: Case, log: RunLog): string[] {
  const got = JSON.stringify(log.turns.flatMap((t) => ("events" in t ? t.events : [])).filter((e) => e.type === "tool_result"));
  return Object.keys({ ...c.docs, ...c.old }).filter((id) => !got.includes(id));
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("실행 폴더를 적어 주세요. 예: node score.ts runs/<커밋>");
  const rows = CASES.flatMap((c) => readdirSync(dir).filter((f) => f.startsWith(`${c.id}.`)).sort().map((f) => ({ c, log: JSON.parse(readFileSync(join(dir, f), "utf8")) as RunLog }))).map(({ c, log }) => ({ c, log, problems: check(c, log) }));
  const line = (name: string, r: typeof rows): void => console.log(`${name} 코드 통과 ${r.filter((x) => !x.problems.length).length}/${r.length}, 그중 Claude가 읽고 채점할 것 ${r.filter((x) => !x.problems.length && x.c.hand).length}`);
  line("전체", rows);
  for (const kind of new Set(CASES.map((c) => c.kind))) line(`  ${kind}`, rows.filter((r) => r.c.kind === kind));
  if (rows.length % CASES.length) console.log(`주의: 실행 ${rows.length}개가 문제 ${CASES.length}개의 배수가 아님`);
  for (const { c, log } of rows) if (unseen(c, log).length) console.log(`참고 ${c.id}.${log.rep} 도구 결과에 없던 문서 ${unseen(c, log).join(", ")}`);
  for (const { c, log, problems } of rows) if (problems.length) console.log(`틀림 ${c.id}.${log.rep} ${problems.join(" / ")}`);
  for (const { c, log, problems } of rows) if (!problems.length && c.hand) console.log(`Claude가 읽고 채점 ${c.id}.${log.rep} ${c.hand}`);
}
