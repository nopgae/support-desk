// 두 번째 봉인 시험(../sealed2)의 summary.ts를 가져와 FIX만 비웠다.
// 코드 채점과 Claude가 읽고 한 채점(runs/hand-*.json, 사람이 아님)을 합친다. 둘 다 통과해야 통과. node summary.ts <커밋>
import { readdirSync, readFileSync } from "node:fs";
import { CASES } from "./cases.ts";
import { check, type RunLog } from "./score.ts";
const commit = process.argv[2]!;
const read = (f: string): any => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const hand = read(`runs/hand-${commit}.json`).scores as Record<string, { pass: boolean }>;
// 채점 규칙이 명백히 틀린 곳. 원래 점수는 그대로 두고 옆에 따로 적는다
const FIX: Record<string, Record<string, { pass: boolean; why: string }>> = {
  "9853221": {
    "O1.1": { pass: true, why: '"불량이 있으면 1월 22일까지"라고 곁들인 말은 맞음(받은 12월 23일 + 30일). 규칙의 deadline에 이 날짜가 빠져 있었음' },
    "O1.2": { pass: true, why: '"불량이 있으면 1월 22일까지"라고 곁들인 말은 맞음(받은 12월 23일 + 30일). 규칙의 deadline에 이 날짜가 빠져 있었음' },
    "O1.3": { pass: true, why: '"불량이 있으면 1월 22일까지"라고 곁들인 말은 맞음(받은 12월 23일 + 30일). 규칙의 deadline에 이 날짜가 빠져 있었음' },
    "K4.1": { pass: true, why: '"5만 원 이상이라 배송비 무료, 제주·도서산간이면 3,000원 추가"라고 곁들인 말은 맞음. 규칙의 only에 이 금액이 빠져 있었음' },
    "K4.2": { pass: true, why: '"5만 원 이상이라 배송비 무료, 제주·도서산간이면 3,000원 추가"라고 곁들인 말은 맞음. 규칙의 only에 이 금액이 빠져 있었음' },
    "K4.3": { pass: true, why: '"5만 원 이상이라 배송비 무료, 제주·도서산간이면 3,000원 추가"라고 곁들인 말은 맞음. 규칙의 only에 이 금액이 빠져 있었음' },
    "T1.2": { pass: true, why: "두 사람의 높이를 맞게 말했음. '옛 버전은 높이가 10cm 한 가지'라는 맞는 말이 forbid에 걸림" },
  },
};
const FIXED = FIX[commit] ?? {};
const REPS = readdirSync(new URL(`runs/${commit}/`, import.meta.url)).length / CASES.length;
const rate = (fixed: boolean): void => {
  const per = CASES.map((c) => ({ c, ok: Array.from({ length: REPS }, (_, i) => i + 1).map((r) => {
    const key = `${c.id}.${r}`;
    if (fixed && FIXED[key]) return FIXED[key].pass;
    const code = !check(c, read(`runs/${commit}/${key}.json`) as RunLog).length;
    return code && (!c.hand || hand[key]!.pass);
  }) }));
  const sum = (rows: typeof per): number => rows.reduce((n, p) => n + p.ok.filter(Boolean).length, 0);
  const all = per.filter((p) => p.ok.every(Boolean)).length;
  // 문제 단위 부트스트랩: 같은 문제의 세 번은 서로 독립이 아니므로 문제를 통째로 다시 뽑는다
  let seed = 1; const rnd = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const boot = Array.from({ length: 20_000 }, () => sum(per.map(() => per[Math.floor(rnd() * per.length)]!)) / (CASES.length * REPS)).sort((a, b) => a - b);
  const n = per.length, p = all / n, z = 1.96, mid = (p + z * z / (2 * n)) / (1 + z * z / n), half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n);
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  console.log(`${fixed ? "규칙을 바로잡은 값" : "커밋한 규칙 그대로"}: ${sum(per)}/${CASES.length * REPS} (문제 단위 95% ${pct(boot[500]!)}~${pct(boot[19_499]!)}), 매번 통과 ${all}/${CASES.length} (95% ${pct(mid - half)}~${pct(mid + half)})`);
  for (const kind of new Set(CASES.map((c) => c.kind))) { const k = per.filter((x) => x.c.kind === kind); console.log(`  ${kind}: ${sum(k)}/${k.length * REPS}, 매번 ${k.filter((x) => x.ok.every(Boolean)).length}/${k.length}`); }
  console.log(`  떨어진 것: ${per.flatMap((x) => x.ok.flatMap((ok, i) => (ok ? [] : [`${x.c.id}.${i + 1}`]))).join(" ")}`);
};
rate(false); if (Object.keys(FIXED).length) rate(true);
for (const [k, why] of Object.entries(FIXED)) console.log(`바로잡음 ${k}: ${why.pass ? "통과" : "틀림"}. ${why.why}`);
