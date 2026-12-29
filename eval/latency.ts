// v2 답 하나에 걸린 시간. 문서 검색을 쓴 답과 쓰지 않은 답을 나눠 본다. 질문이 서로 달라서 검색만의 값은 아니다.
//   node eval/latency.ts [이름=v2]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNS, type RunLog } from "./run.ts";

const dir = join(RUNS, process.argv[2] ?? "v2");
const turns = readdirSync(dir).flatMap((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")) as RunLog).turns.flatMap((t) => ("events" in t && t.ms ? [t] : [])).map((t, i) => ({ ms: t.ms!, first: i === 0, tools: t.events.flatMap((e) => (e.type === "tool" ? [e.name] : [])) })));
const show = (name: string, rows: typeof turns): void => {
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  const at = (p: number): string => (ms[Math.min(ms.length - 1, Math.floor(ms.length * p))]! / 1000).toFixed(1);
  console.log(`${name}: ${ms.length}개, 가운데 ${at(0.5)}초, 느린 10% ${at(0.9)}초부터, 가장 느린 것 ${at(1)}초`);
};
for (const [name, first] of [["첫 답", true], ["이어진 답", false]] as const) {
  show(`${name}, 문서 검색 씀`, turns.filter((t) => t.first === first && t.tools.includes("search_docs")));
  show(`${name}, 도구는 썼지만 문서 검색은 안 씀`, turns.filter((t) => t.first === first && t.tools.length && !t.tools.includes("search_docs")));
}
