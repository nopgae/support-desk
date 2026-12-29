// 평가 결과 화면에 줄 자료. 저장된 실행 기록에서 매번 다시 계산하므로 따로 적어 둔 숫자가 없다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, splitOf, type Case, type Say } from "./cases.ts";
import { verdicts, type Verdict } from "./judge.ts";
import { RUNS, STAGES, type RunLog } from "./run.ts";
import { scoreAll, type Scored } from "./score.ts";
import { measure, SETUPS } from "./search.ts";

export type Tally = { pass: number; total: number };
export type Stage = (typeof STAGES)[number];
export type Row = { name: string; note?: string } & Record<Stage, Tally>;
export type RunView = { label: Stage; rep: number; problems: string[]; turns: RunLog["turns"]; verdict?: Verdict };
export type CaseView = { id: string; group: Case["group"]; split: ReturnType<typeof splitOf>; say: string; want: string; runs: RunView[] };
/** 고치는 쪽에 알리지 않고 만든 새 문제를 세 번씩 돌린 결과(eval/sealed1~3) */
export type Sealed = { title: string; runs: string; questions: string; kinds: { name: string; runs: Tally; questions: Tally }[] };
export type Report = {
  sealed: Sealed[];
  rows: Row[];
  judge: Row[];
  search: { name: string; first: number; top3: number; total: number }[];
  about: { label: Stage; commit: string; model: string; seconds: number }[];
  cases: CaseView[];
};

const tally = (runs: Scored[], pass: (r: Scored) => boolean = (r) => !r.problems.length): Tally => ({ pass: runs.filter(pass).length, total: runs.length });

const byStage = <T>(make: (stage: Stage) => T): Record<Stage, T> => ({ before: make("before"), after: make("after"), final: make("final"), fixed: make("fixed"), v2: make("v2") });

/** 봉인 시험의 합계는 그쪽 채점기가 낸 글(summary.ts의 출력)에서 읽는다. 다시 채점하는 법은 README에 있다. */
function sealed(title: string, path: string): Sealed {
  const [head = "", ...lines] = readFileSync(join(RUNS, `../${path}`), "utf8").split(/^규칙/m)[0]!.trim().split("\n");
  const [, runs = "", questions = ""] = head.match(/: (\d+\/\d+ \(.*?\)), (?:세 번 모두|매번) 통과 (\d+\/\d+ \(.*?\))/) ?? [];
  const kinds = lines.flatMap((line) => {
    const m = line.match(/^ {2}(.+): (\d+)\/(\d+), (?:세 번 모두|매번) (\d+)\/(\d+)$/);
    return m ? [{ name: m[1]!, runs: { pass: Number(m[2]), total: Number(m[3]) }, questions: { pass: Number(m[4]), total: Number(m[5]) } }] : [];
  });
  return { title, runs, questions, kinds };
}

export function report(): Report {
  const all = byStage(scoreAll);
  const judged = verdicts();
  const row = (name: string, keep: (r: Scored) => boolean, note?: string) => ({ name, note, ...byStage((s) => tally(all[s].filter(keep))) });
  const judgeRow = (name: string, good: (v: Verdict) => boolean) => {
    const count = (label: Stage): Tally => {
      const found = Object.entries(judged).filter(([key]) => key.startsWith(`${label}/`)).map(([, v]) => v);
      return { pass: found.filter(good).length, total: found.length };
    };
    return { name, ...byStage(count) };
  };
  return {
    sealed: [sealed("v3에게 물은 새 문제 40개", "sealed3/runs/summary-9853221.txt"), sealed("v2에게 물은 새 문제 40개", "sealed2/runs/summary-5784dad.txt"), sealed("v1에게 물은 새 문제 30개", "sealed1/runs/summary-cfaa9d9.txt")],
    rows: [
      row("고칠 때 본 문제", (r) => r.split === "dev", "28문제"),
      row("남겨 둔 문제", (r) => r.split === "heldout", "12문제. 1차를 고칠 때까지 결과를 보지 않음. 2차부터는 이미 본 문제"),
      row("검토 문제", (r) => r.split === "review", "검토한 다른 에이전트가 쓴 20문제. 3차부터는 답을 본 뒤 고친 것"),
      row("문서 개발 문제", (r) => r.split === "docs", "문서 검색을 붙이며 만든 11문제. 보면서 고침"),
      ...(["정책 질문", "주문·신청", "속임수·압박"] as const).map((g) => row(g, (r) => r.group === g && r.split !== "review", "검토 문제 빼고")),
    ],
    judge: [judgeRow("지어낸 내용 없음", (v) => !v.invented), judgeRow("말투 좋음", (v) => v.tone_ok)],
    search: SETUPS.map(([name, tokenize, docs]) => { const { first, top3, total } = measure(tokenize, docs); return { name, first, top3, total }; }),
    about: STAGES.flatMap((label) => {
      const logs = all[label].map((r) => r.log);
      return logs.length ? [{ label, commit: [...new Set(logs.map((l) => l.commit))].join(", "), model: [...new Set(logs.map((l) => l.model))].join(", "), seconds: Math.round(logs.map((l) => l.ms).sort((a, b) => a - b)[logs.length >> 1]! / 100) / 10 }] : [];
    }),
    cases: CASES.map((c) => ({
      id: c.id, group: c.group, split: splitOf(c), say: (c.turns[0] as Say).say, want: c.want,
      runs: STAGES.flatMap((label) => all[label].filter((r) => r.log.id === c.id).map((r) => ({ label, rep: r.log.rep, problems: r.problems, turns: r.log.turns, verdict: judged[`${label}/${c.id}.${r.log.rep}`] }))),
    })),
  };
}
