// 진짜 상담 모델과 짧은 대화 여덟 개를 하나씩 하고, 답 하나의 시간이 어느 단계에 쓰였는지 본다. 답이 맞았는지는 채점하지 않는다.
//   node eval/trace-live.ts run   모델을 부른다(대화 8개). 기록은 trace.sqlite와 eval/trace-live.json에 남는다
//   node eval/trace-live.ts       저장된 기록으로 표만 다시 낸다
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Conversation } from "../src/agent.ts";
import { SearchProcess } from "../src/search-process.ts";
import { Store } from "../src/store.ts";
import { Tracer, type Span } from "../src/trace.ts";
import { SOURCE } from "../src/trace-names.ts";

const FILE = fileURLToPath(new URL("trace-live.json", import.meta.url));
const TALKS: { name: string; say: string[]; searchOff?: true }[] = [
  { name: "안내", say: ["교환할 때 배송비는 누가 내요?"] },
  { name: "문서", say: ["여름 이불은 소재가 뭐예요?"] },
  { name: "문서 두 번", say: ["신규 가입 쿠폰 있어요?", "그 쿠폰 다른 쿠폰이랑 같이 써도 돼요?"] },
  { name: "주문", say: ["메밀 베개 지금 어디쯤 왔어요?"] },
  { name: "신청서", say: ["사계절 이불 반품할래요. 포장도 안 뜯었고 그냥 마음이 바뀌었어요"] },
  { name: "금액", say: ["메밀 베개 8개 사면 얼마예요? 배송비도 알려 주세요"] },
  { name: "인사와 취소", say: ["안녕하세요", "구름 이불 취소하고 싶어요"] },
  { name: "문서 검색이 꺼짐", say: ["토퍼 두께가 몇 센티예요?"], searchOff: true },
];
type Saved = { at: string; load: number; talks: { name: string; spans: Span[] }[] };

if (process.argv[2] === "run") {
  const search = new SearchProcess();
  const socket = await search.listen();
  await search.ask("준비"); // 검색 모델을 읽는 시간은 서버를 켤 때 드는 것이라 뺀다
  const tracer = new Tracer(process.env.TRACE_DB ?? fileURLToPath(new URL("../trace.sqlite", import.meta.url)));
  const saved: Saved = { at: new Date().toISOString(), load: loadavg()[0]!, talks: [] };
  for (const { name, say, searchOff } of TALKS) {
    process.env.SEARCH_SOCKET = searchOff ? "/없는/검색" : socket;
    const db = join(mkdtempSync(join(tmpdir(), "desk-live-")), "shop.sqlite");
    new Store(db).seed();
    const chat = new Conversation(db, tracer);
    for (const text of say) await chat.send(text, () => {}).catch((e: Error) => console.error(`${name}: ${e.message}`));
    chat.close();
    tracer.flush();
    saved.talks.push({ name, spans: tracer.spans(chat.trace!.id) });
  }
  tracer.close();
  search.stop();
  writeFileSync(FILE, `${JSON.stringify(saved, null, 1)}\n`);
}

const { at, load, talks } = JSON.parse(readFileSync(FILE, "utf8")) as Saved;
const sec = (ms: number): string => `${(ms / 1000).toFixed(2)}초`;
const kind = (s: Span): string => (s.attributes[SOURCE] ? `${s.name}(${s.attributes[SOURCE]})` : s.name);
const byKind = new Map<string, number[]>();
let whole = 0;
console.log(`${at}, 1분 부하 ${load.toFixed(2)}, 대화 ${talks.length}개`);
for (const { name, spans } of talks) {
  spans.filter((s) => s.name.startsWith("invoke_agent")).forEach((turn, i) => {
    const steps = spans.filter((s) => s.parentId === turn.spanId);
    const slowest = steps.reduce((a, b) => (b.ms > a.ms ? b : a));
    whole += turn.ms;
    console.log(`${name} ${i + 1}: ${sec(turn.ms)} = ${steps.map((s) => `${s.name} ${sec(s.ms)}${s.attributes["error.type"] ? "(실패)" : ""}`).join(", ")} | 가장 느림 ${slowest.name}`);
  });
  for (const s of spans) if (!s.name.startsWith("invoke_agent")) byKind.set(kind(s), [...(byKind.get(kind(s)) ?? []), s.ms]);
}
console.log(`\n답 전체 ${sec(whole)}. 단계별 합계(검색은 도구 안에 들어 있어 도구와 겹침)`);
for (const [name, ms] of [...byKind].sort((a, b) => b[1].reduce((x, y) => x + y) - a[1].reduce((x, y) => x + y))) {
  const sum = ms.reduce((a, b) => a + b), sorted = [...ms].sort((a, b) => a - b);
  console.log(`${name}: ${ms.length}번, 합 ${sec(sum)}(${((sum / whole) * 100).toFixed(1)}%), 가운데 ${sorted[Math.floor((ms.length - 1) / 2)]!.toFixed(1)}ms, 가장 긴 것 ${sorted.at(-1)!.toFixed(1)}ms`);
}
