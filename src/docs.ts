// 문서 검색 결과를 상담에 쓸 수 있게 다듬는다. 찾는 일은 search-process.ts가 한다.
import { askShared, SearchProcess, type RawDoc } from "./search-process.ts";

/** note: 이 문서를 어떻게 써야 하는지 코드가 붙인 말 */
export type DocHit = RawDoc & { note?: string };

const SHOW = 4;
/** 기간이 끝났는데 rag.py가 '옛 문서'로 걸러 주지 않는 공지. 지금 규정으로 읽힐 수 있어 뺀다. */
export const EXPIRED = ["ret-07", "note-02"]; // 2025년 연말 반품 30일 행사, 2026년 추석 출고

// 상담 서버가 띄운 검색을 함께 쓴다. MCP 서버만 따로 켠 경우에는 직접 하나 띄운다
let own: SearchProcess | undefined;
const ask = (query: string): Promise<RawDoc[]> => (process.env.SEARCH_SOCKET ? askShared(process.env.SEARCH_SOCKET, query) : (own ??= new SearchProcess()).ask(query));
/** 고객이 첫 질문을 쓰는 동안 모델을 읽어 둔다. */
export const warmDocs = (): void => { if (!process.env.SEARCH_SOCKET) own ??= new SearchProcess(); };

/** 문서마다 조심할 점을 붙인다. products는 이 고객이 주문한 상품 이름들이다. */
export function annotate(found: RawDoc[], products: string[]): DocHit[] {
  const docs = found.filter((d) => !EXPIRED.includes(d.id));
  const top = docs.slice(0, SHOW);
  // 옛 상품 문서만 보이면 지금 것으로 오해하므로, 찾은 것 중 새 버전이 있으면 함께 준다
  for (const old of top.filter((d) => d.outdated)) {
    const current = docs.find((d) => d.title === old.title && !d.outdated);
    if (current && !top.includes(current)) top.push(current);
  }
  return top.map(({ id, title, date, outdated, text }) => {
    const others = docs.filter((d) => d.title === title && d.outdated !== outdated);
    const alike = products.filter((p) => p !== title && p.split(" ").every((word) => title.includes(word)));
    const note = [
      outdated && `옛 버전 상품입니다. ${others[0] ? `${others[0].date} 전에 산 고객에게만 맞습니다. ` : ""}언제 샀는지 모르면 묻거나, 어느 버전 이야기인지 함께 말하세요.`,
      !outdated && others[0] && `${date}부터 파는 지금 버전입니다. 언제 산 것인지 고객이 말하지 않았으면, ${date}부터 파는 것 기준이고 그 전에 산 상품은 다르다는 말을 답에 꼭 넣으세요.`,
      ...alike.map((p) => `이 문서는 '${title}' 이야기입니다. 고객이 '${title}'을 물었으면 그대로 답하세요. 고객이 주문한 '${p}'와는 색상과 가격이 다른 별개의 상품이니, '${p}'의 소재나 무게를 물었을 때는 이 문서로 답하지 마세요.`),
    ].filter(Boolean).join(" ");
    return { id, title, date, outdated, text, ...(note && { note }) };
  });
}

export const searchDocs = async (query: string, products: string[]): Promise<DocHit[]> => annotate(await ask(query), products);
