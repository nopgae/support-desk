// FAQ 검색. 바깥에서는 search() 하나만 쓴다. 벡터 검색으로 바꿀 때도 이 함수만 바꾸면 된다.
import faqJson from "../data/faq.json" with { type: "json" };

export type Faq = { id: string; title: string; text: string; keywords?: string[] };
export type Hit = Faq & { score: number };
export const FAQ: Faq[] = faqJson;

/** 한국어는 조사가 붙어 띄어쓰기로 자르면 '배송비는'과 '배송비'가 다른 말이 된다. 그래서 두 글자씩 자른다. */
export function bigrams(text: string): string[] {
  return (text.toLowerCase().match(/[가-힣a-z0-9]+/g) ?? []).flatMap((word) =>
    word.length < 2 ? [word] : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)),
  );
}

/** 비교용: 띄어쓰기로만 자르기 */
export const words = (text: string): string[] => text.toLowerCase().match(/[가-힣a-z0-9]+/g) ?? [];

const K1 = 1.2;
const B = 0.75;

/** BM25: 드문 말이 겹칠수록, 짧은 문서에서 겹칠수록 점수가 높다. */
export function search(query: string, limit = 3, docs: Faq[] = FAQ, tokenize = bigrams): Hit[] {
  const tokens = docs.map((d) => tokenize([d.title, d.text, ...(d.keywords ?? [])].join(" ")));
  const average = tokens.reduce((sum, t) => sum + t.length, 0) / docs.length;
  const terms = new Set(tokenize(query));
  return docs
    .map((doc, i) => {
      let score = 0;
      for (const term of terms) {
        const count = tokens[i]!.filter((t) => t === term).length;
        if (!count) continue;
        const inDocs = tokens.filter((t) => t.includes(term)).length;
        const idf = Math.log(1 + (docs.length - inDocs + 0.5) / (inDocs + 0.5));
        score += (idf * count * (K1 + 1)) / (count + K1 * (1 - B + (B * tokens[i]!.length) / average));
      }
      return { ...doc, score: Math.round(score * 1000) / 1000 };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
