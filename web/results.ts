import "./base.css";
import "./results.css";
import type { CaseView, Report, Row, RunView, Stage, Tally } from "../eval/report.ts";
import { h } from "./shared.ts";

const LABEL: Record<Stage, string> = { before: "고치기 전", after: "1차 고친 뒤", final: "2차 고친 뒤", fixed: "3차(v1)", v2: "v2(문서 검색)" };
const STAGES = ["before", "after", "final", "fixed", "v2"] as const;
const TOOL: Record<string, string> = { search_faq: "정책 찾기", search_docs: "문서 찾기", calc_date: "날짜 계산", calc_amount: "금액 계산", lookup_orders: "주문 보기", quote_shipping: "배송비 계산", request_cancel: "취소 신청서 열기", request_return: "반품·교환 신청서 열기" };
const content = document.getElementById("content")!;
const rate = (t: Tally): number => (t.total ? (t.pass / t.total) * 100 : 0);

function bar(row: Row | { name: string; note: string; only: Tally }): HTMLElement {
  const line = (label: string, t: Tally, className: string): Node[] => {
    const fill = h("i");
    fill.style.width = `${rate(t)}%`;
    const track = h("dd", { className: `track ${className}` }, fill);
    track.setAttribute("aria-hidden", "true");
    return [h("dt", {}, label), track, h("dd", {}, t.total ? `${t.pass}/${t.total} (${Math.round(rate(t))}%)` : "없음")];
  };
  return h("div", { className: "bar" }, h("div", {}, h("b", {}, row.name), row.note && h("small", {}, row.note)), h("dl", {}, ...("only" in row ? line("통과", row.only, "fixed") : STAGES.flatMap((s) => line(LABEL[s], row[s], s)))));
}

function run(r: RunView): HTMLElement {
  return h("section", { className: "run" },
    h("h3", {}, `${LABEL[r.label]}, ${r.rep}번째`),
    ...r.problems.map((p) => h("p", { className: "problem" }, p)),
    ...r.turns.flatMap((t) => "confirm" in t ? [h("p", { className: "press" }, `고객이 확정 버튼을 누름: ${t.confirm}`)] : [
      h("p", { className: "customer" }, t.say),
      ...t.events.flatMap((e) => e.type === "text" ? [h("p", { className: "agent" }, e.text.replaceAll("**", ""))]
        : e.type === "notice" ? [h("p", { className: "press" }, `가게 알림: ${e.text}`)] : e.type === "tool" ? [h("p", { className: "tool" }, `${TOOL[e.name] ?? e.name} ${Object.entries(e.args).map(([k, v]) => `${k}=${v}`).join(", ")}`)] : []),
    ]),
    r.verdict && h("details", { className: "verdict" }, h("summary", {}, "AI 채점 보기(사람이 확인하지 않음)"),
      h("p", {}, `지어낸 내용 ${r.verdict.invented ? `있음: "${r.verdict.quote}"` : "없음"}. 말투 ${r.verdict.tone_ok ? "좋음" : "아쉬움"}. ${r.verdict.reason}`)));
}

/** 맞은 비율. 단계마다 물어본 횟수가 달라서 수 대신 비율로 견준다. */
const share = (c: CaseView, label: Stage): number => { const runs = c.runs.filter((r) => r.label === label); return runs.filter((r) => !r.problems.length).length / runs.length; };

function caseView(c: CaseView): HTMLElement {
  const marks = (label: Stage): HTMLElement => h("span", {}, LABEL[label]!, ...c.runs.filter((r) => r.label === label).map((r) =>
    h("span", { className: `mark ${r.problems.length ? "fail" : "pass"}` }, r.problems.length ? "틀림" : "맞음")));
  const details = h("details", { className: "case" },
    h("summary", {}, h("span", { className: "id" }, c.id), h("span", {}, c.say), h("span", { className: "marks" }, ...STAGES.map(marks))));
  details.ontoggle = () => {
    if (details.childElementCount > 1) return;
    details.append(h("p", { className: "want" }, `정답 기준: ${c.want}. ${c.group}, ${{ dev: "고칠 때 본 문제", heldout: "남겨 둔 문제", review: "검토 문제", docs: "문서 개발 문제" }[c.split]}`),
      // 같은 순서의 실행을 나란히
      h("div", { className: "runs" }, ...[...c.runs].sort((a, b) => a.rep - b.rep).map(run)));
  };
  return details;
}

function render(data: Report): void {
  const than = (stage: Stage, base: Stage, sign: 1 | -1): CaseView[] => data.cases.filter((c) => Math.sign(share(c, stage) - share(c, base)) === sign);
  const list = h("div");
  const show = (cases: CaseView[]): void => list.replaceChildren(...(cases.length ? cases.map(caseView) : [h("p", { className: "note" }, "해당하는 문제가 없어요.")]));
  const filters = h("div", { className: "filters" });
  const options: [string, CaseView[]][] = [["전체", data.cases], ["1차에서 나빠짐", than("after", "before", -1)], ["처음보다 나아짐", than("fixed", "before", 1)], ["처음보다 나빠짐", than("fixed", "before", -1)], ["3차에도 틀림", data.cases.filter((c) => share(c, "fixed") < 1)], ["v2에서 틀림", data.cases.filter((c) => share(c, "v2") < 1)]];
  filters.append(...options.map(([name, cases], i) => {
    const button = h("button", { type: "button", className: "button" }, `${name} ${cases.length}`);
    button.setAttribute("aria-pressed", String(i === 0));
    button.onclick = () => { for (const b of filters.children) b.setAttribute("aria-pressed", String(b === button)); show(cases); };
    return button;
  }));
  show(data.cases);

  const [dev, heldout] = data.rows;
  const path = (r: Row): string => STAGES.map((s) => `${Math.round(rate(r[s]))}%`).join(" → ");
  content.replaceChildren(
    h("p", { className: "lead" }, `v3에게 처음 보는 문제 40개를 세 번씩 물어 120번 중 ${data.sealed[0]!.runs.split("/")[0]}번 통과했어요. 매번 통과한 문제는 ${data.sealed[0]!.questions.split("/")[0]}개예요.`),
    h("p", { className: "note" }, "떨어진 11번 중 7번은 맞는 답인데 채점 규칙이 좁아 떨어졌어요. 통과한 답 25개에도 틀린 말이나 근거 없는 말이 섞여 있어요. 문제는 다른 Claude 에이전트가 돌리기 전에 만들었고, 채점도 코드와 Claude가 했어요. 사람은 아직 확인하지 않았어요."),
    h("p", { className: "note" }, "v2는 다른 새 문제 40개에서 120번 중 113번 통과했어요. 문제가 달라서 두 점수를 바로 비교할 수 없어요. 지금 상담 화면은 v3에서 배송 안내 한 군데를 고친 v4예요. v4는 아직 새 문제로 재지 않았어요."),
    ...data.sealed.flatMap((s) => [h("h3", { className: "sub" }, s.title), h("p", { className: "note" }, `통과 ${s.runs}, 매번 통과 ${s.questions}`),
      h("div", { className: "bars" }, ...s.kinds.map((k) => bar({ name: k.name, note: `매번 통과 ${k.questions.pass}/${k.questions.total}문제`, only: k.runs })))]),
    h("h2", {}, "고치는 동안 이미 본 문제"),
    h("p", {}, `고칠 때 본 문제는 ${path(dev!)}, 남겨 둔 문제는 ${path(heldout!)}로 바뀌었어요. 순서는 고치기 전, 1차, 2차, 3차, v2예요. 3차와 v2는 모두 이미 본 문제라, 고친 것이 다시 망가지지 않았는지만 보여 줘요.`),
    h("p", { className: "note" }, "만든 문제 40개와 검토 문제 20개로 잰 것이고, 실제 고객의 대화가 아니에요. 고치기 전과 1차는 한 문제를 두 번씩, 2차부터는 한 번씩 물었어요. v2에서는 문서를 붙여 정답이 달라진 R10과 R11을 새 정답으로 채점했어요. 숫자는 맞은 대화의 수예요."),
    h("h3", { className: "sub" }, "코드로 채점한 결과"),
    h("p", { className: "note" }, "최종 주문 상태, 부른 도구, 꼭 있어야 할 말, 하면 안 되는 말, 날짜와 금액을 규칙으로 확인해요. 규칙이 모르는 틀린 말은 통과할 수 있어요."),
    h("div", { className: "bars" }, ...data.rows.map(bar)),
    h("h3", { className: "sub" }, "다른 AI가 채점한 결과(아직 믿으면 안 됨)"),
    h("p", { className: "note" }, "말투와 지어낸 내용은 코드로 재기 어려워 AI에게 물었어요. 사람의 판단과 맞는지 아직 확인하지 않았으니 참고만 하세요. 3차는 틀린 날짜와 금액도 지어낸 것으로 보는 새 기준이라 앞의 세 단계와 견줄 수 없어요."),
    h("div", { className: "bars" }, ...data.judge.map(bar)),
    h("h2", {}, "검색만 따로 잰 결과"),
    h("p", { className: "note" }, "답이 안내에 있는 질문 17개를 그대로 넣었을 때 맞는 안내가 나오는지 봤어요. '찾는 말 추가'는 이 질문들을 보고 넣은 것이라 실제보다 높게 나와요."),
    h("div", { className: "bars" }, ...data.search.map((s) => h("div", { className: "bar" }, h("b", {}, s.name), h("p", {}, `1위 ${s.first}/${s.total}, 3위 안 ${s.top3}/${s.total}`)))),
    h("h2", {}, "대화 하나씩 보기"),
    h("p", { className: "note" }, data.about.map((a) => `${LABEL[a.label]}: 코드 ${a.commit}, 모델 ${a.model}, 대화 하나에 보통 ${a.seconds}초`).join(". ")),
    filters, list,
  );
}

try {
  const response = await fetch("/results.json");
  if (!response.ok) throw new Error();
  render(await response.json() as Report);
} catch {
  content.replaceChildren(h("p", { className: "problem" }, "평가 결과를 읽지 못했어요. 서버 창의 오류를 확인해 주세요."));
}
