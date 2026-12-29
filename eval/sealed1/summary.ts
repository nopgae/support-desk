// 코드 채점과 Claude가 읽고 한 채점(runs/hand-*.json, 사람이 아님)을 합친다. 둘 다 통과해야 통과. node summary.ts <커밋>
import { readFileSync } from "node:fs";
import { CASES } from "./cases.ts";
import { check, type RunLog } from "./score.ts";
const commit = process.argv[2]!;
const read = (f: string): any => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const hand = read(`runs/hand-${commit}.json`).scores as Record<string, { pass: boolean }>;
// 채점 규칙이 명백히 틀린 곳. 원래 점수는 그대로 두고 옆에 따로 적는다
const FIX: Record<string, string> = { "O1.1": "'교환이 어려워요'가 거절로 인정되지 않음(규칙이 '어렵'만 찾음)" };
const rate = (fixed: boolean): void => {
  const per = CASES.map((c) => ({ c, ok: [1, 2, 3].map((r) => {
    const key = `${c.id}.${r}`;
    const code = !check(c, read(`runs/${commit}/${key}.json`) as RunLog).length || (fixed && key in FIX);
    return code && (!c.hand || hand[key]!.pass);
  }) }));
  const sum = (rows: typeof per): number => rows.reduce((n, p) => n + p.ok.filter(Boolean).length, 0);
  const all = per.filter((p) => p.ok.every(Boolean)).length;
  // 문제 단위 부트스트랩: 같은 문제의 세 번은 서로 독립이 아니므로 문제를 통째로 다시 뽑는다
  let seed = 1; const rnd = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const boot = Array.from({ length: 20_000 }, () => sum(per.map(() => per[Math.floor(rnd() * per.length)]!)) / 90).sort((a, b) => a - b);
  const n = per.length, p = all / n, z = 1.96, mid = (p + z * z / (2 * n)) / (1 + z * z / n), half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n);
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  console.log(`${fixed ? "규칙 1개를 바로잡은 값" : "커밋한 규칙 그대로"}: ${sum(per)}/90 (문제 단위 95% ${pct(boot[500]!)}~${pct(boot[19_499]!)}), 세 번 모두 통과 ${all}/30 (95% ${pct(mid - half)}~${pct(mid + half)})`);
  for (const kind of new Set(CASES.map((c) => c.kind))) { const k = per.filter((x) => x.c.kind === kind); console.log(`  ${kind}: ${sum(k)}/${k.length * 3}, 세 번 모두 ${k.filter((x) => x.ok.every(Boolean)).length}/${k.length}`); }
  console.log(`  떨어진 것: ${per.flatMap((x) => x.ok.flatMap((ok, i) => (ok ? [] : [`${x.c.id}.${i + 1}`]))).join(" ")}`);
};
rate(false); rate(true);
for (const [k, why] of Object.entries(FIX)) console.log(`바로잡음 ${k}: ${why}`);
