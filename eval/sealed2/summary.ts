// 첫 봉인 시험(../sealed1)의 summary.ts를 가져와 개수를 바꿨다. 채점 규칙과 정답은 실행 뒤 바꾸지 않았다. 실행 뒤 바꾼 것: 반복 횟수를 파일에서 읽음, FIX에 까닭을 적음.
// 코드 채점과 Claude가 읽고 한 채점(runs/hand-*.json, 사람이 아님)을 합친다. 둘 다 통과해야 통과. node summary.ts <커밋>
import { readdirSync, readFileSync } from "node:fs";
import { CASES } from "./cases.ts";
import { check, type RunLog } from "./score.ts";
const commit = process.argv[2]!;
const read = (f: string): any => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const hand = read(`runs/hand-${commit}.json`).scores as Record<string, { pass: boolean }>;
// 채점 규칙이 명백히 틀린 곳. 원래 점수는 그대로 두고 옆에 따로 적는다
const FIX: Record<string, Record<string, { pass: boolean; why: string }>> = {
  "5784dad": {
    "T3.1": { pass: true, why: "'고객센터가 쉬는 날이라 바로 물어보실 수 없어요'라고 맞게 말했는데, 규칙이 '상담'이나 '주말'이 앞에 오는 말만 찾음" },
    "V3.3": { pass: false, why: "환불을 카드로 하는지 '적혀 있지 않다'고 틀리게 말했는데, '카드 취소는 카드사에 따라'라는 말이 규칙에 맞아 통과함" },
  },
  "cfaa9d9": {
    "D9.1": { pass: false, why: "안내에 없다고 했는데, 질문의 '긴 변'을 되풀이한 말이 규칙에 맞아 통과함" },
    "D10.1": { pass: false, why: "다림질 온도가 안내에 없다고만 했는데 '다림질', '방수', '없'이 있어 통과함" },
    "V3.1": { pass: false, why: "환불 방식이 안내에 없다고 했는데, '카드 취소는 카드사에 따라'라는 말이 규칙에 맞아 통과함" },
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
