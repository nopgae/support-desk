// 한 답 안에서 같은 문서를 두 번 찾은 일을 센다. 저장된 대화만 읽고 AI는 쓰지 않는다.
//   node eval/repeat-search.ts <실행 폴더>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunLog } from "./sealed2/score.ts";

const dir = process.argv[2];
if (!dir) throw new Error("실행 폴더를 적어 주세요. 예: node eval/repeat-search.ts eval/sealed2/runs/5784dad");
type Search = { name: string; query: string; ids: string[] };
let answers = 0, searched = 0, twice = 0;
const same: string[] = [];
for (const f of readdirSync(dir).sort()) for (const [i, turn] of (JSON.parse(readFileSync(join(dir, f), "utf8")) as RunLog).turns.entries()) {
  if (!("events" in turn)) continue;
  answers++;
  const args = new Map(turn.events.flatMap((e) => (e.type === "tool" ? [[e.id, e.args] as const] : [])));
  const found: Search[] = turn.events.flatMap((e) => {
    const docs = e.type === "tool_result" && !e.isError ? (e.data as { docs?: { id: string }[] }).docs : undefined;
    return e.type === "tool_result" && docs?.length ? [{ name: e.name, query: String(args.get(e.id)?.query), ids: docs.map((d) => d.id).sort() }] : [];
  });
  if (found.length) searched++;
  if (found.length > 1) twice++;
  // 뒤의 검색이 새 문서를 하나도 가져오지 못함
  const wasted = found.filter((s, k) => k && s.ids.every((id) => found.slice(0, k).some((p) => p.ids.includes(id))));
  if (wasted.length) same.push(`${f.replace(".json", "")} ${i + 1}번째: ${found.map((s) => `${s.name} "${s.query}"`).join(" → ")}`);
}
console.log(`답 ${answers}번, 문서를 찾은 답 ${searched}번, 두 번 넘게 찾은 답 ${twice}번, 그중 새 문서가 하나도 없던 검색이 있는 답 ${same.length}번`);
for (const line of same) console.log(`  ${line}`);
