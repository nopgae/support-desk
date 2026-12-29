"""포근상점(가상) 문서 검색: BM25, e5 임베딩, 둘을 합친 하이브리드.

따로 하던 검색 실험에서 복사했다. 모델 폴더를 E5_DIR로 받는 것만 다르다.

사용: python rag.py "이불 몇 도에 빨아요?" [--method bm25] [--k 3]   → JSON 한 줄
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
from collections import Counter
from dataclasses import dataclass
from functools import cache, cached_property
from pathlib import Path

import numpy as np
from kiwipiepy import Kiwi

ROOT = Path(__file__).parent
MODEL_DIR = Path(os.environ.get("E5_DIR", ROOT.parent / "models" / "e5-small"))
THRESHOLDS = ROOT / "results" / "thresholds.json"
TODAY = "2026-12-29"  # 실험 기준일
Ranking = list[tuple[str, float]]  # (문서 번호, 점수), 높은 점수부터

# 손님 말 → 문서 말. 개발 질문에서 틀린 것만 보고 만들었다.
SYNONYMS = {
    "택배비": "배송비", "송장": "운송장", "비번": "비밀번호", "계정": "회원", "포인트": "적립금",
    "할인권": "쿠폰", "리뷰": "후기", "공짜": "무료 사은품", "묶음": "세트", "깎아": "할인",
}


@dataclass(frozen=True)
class Doc:
    id: str
    kind: str
    date: str
    series: str
    title: str
    text: str


def load_docs(path: Path = ROOT / "data" / "docs.md") -> list[Doc]:
    docs = []
    for block in re.split(r"^## ", path.read_text(), flags=re.M)[1:]:
        head, body = block.split("\n", 1)
        docs.append(Doc(*(p.strip() for p in head.split("|")), text=body.strip()))
    return docs


def current_docs(docs: list[Doc], today: str = TODAY, keep_products: bool = False) -> list[Doc]:
    """같은 묶음에서는 오늘까지 시행된 것 중 가장 새 문서만 남긴다.

    keep_products면 옛 상품 문서는 남긴다. 예전에 산 손님이 물어볼 수 있다.
    """
    live = [d for d in docs if d.date <= today]
    newest: dict[str, str] = {}
    for d in live:
        newest[d.series] = max(newest.get(d.series, ""), d.date)
    return [d for d in live if d.series == "-" or d.date == newest[d.series] or (keep_products and d.kind == "상품")]


def expand(query: str) -> str:
    """문서에서 쓰는 말을 질문 뒤에 덧붙인다."""
    extra = [official for word, official in SYNONYMS.items() if word in query]
    return " ".join([query, *extra])


def chunk(text: str, size: int = 2) -> list[str]:
    """문장(표는 줄) 2개씩, 1개를 겹쳐서 자른다."""
    parts = [s.strip() for s in re.split(r"(?<=[.])\s+|\n", text) if s.strip()]
    return [" ".join(parts[i : i + size]) for i in range(max(1, len(parts) - size + 1))]


class KiwiTokenizer:
    """조사·어미를 떼고 뜻이 있는 형태소만 남긴다."""

    KEEP = ("N", "V", "MA", "XR", "SL", "SN")

    def __init__(self) -> None:
        self.kiwi = Kiwi(num_workers=1)

    def __call__(self, text: str) -> list[str]:
        text = re.sub(r"(?<=\d),(?=\d{3})", "", text)
        return [t.form.lower() for t in self.kiwi.tokenize(text) if t.tag.startswith(self.KEEP)]


class BM25:
    def __init__(self, corpus: list[list[str]], k1: float = 1.5, b: float = 0.75) -> None:
        self.tf = [Counter(d) for d in corpus]
        length = np.array([len(d) for d in corpus], dtype=float)
        self.norm = k1 * (1 - b + b * length / length.mean())
        self.k1 = k1
        df = Counter(t for d in self.tf for t in d)
        self.idf = {t: math.log(1 + (len(corpus) - n + 0.5) / (n + 0.5)) for t, n in df.items()}

    def scores(self, query: list[str]) -> np.ndarray:
        out = np.zeros(len(self.tf))
        for t in query:
            if t in self.idf:
                tf = np.array([d[t] for d in self.tf], dtype=float)
                out += self.idf[t] * tf * (self.k1 + 1) / (tf + self.norm)
        return out


class E5:
    def __init__(self) -> None:
        import torch
        from transformers import AutoModel, AutoTokenizer

        torch.set_num_threads(4)
        self.torch = torch
        self.tok = AutoTokenizer.from_pretrained(MODEL_DIR, local_files_only=True)
        self.model = AutoModel.from_pretrained(MODEL_DIR, local_files_only=True, use_safetensors=True).eval()

    def encode(self, texts: list[str], prefix: str) -> np.ndarray:
        out = []
        for i in range(0, len(texts), 16):
            batch = self.tok([f"{prefix}: {t}" for t in texts[i : i + 16]], padding=True, truncation=True,
                             max_length=512, return_tensors="pt")
            with self.torch.inference_mode():
                hidden = self.model(**batch).last_hidden_state
            mask = batch["attention_mask"].unsqueeze(-1)
            mean = (hidden * mask).sum(1) / mask.sum(1)
            out.append(self.torch.nn.functional.normalize(mean, dim=1).numpy())
        return np.concatenate(out)


def rrf(rankings: list[Ranking], k: int = 60) -> Ranking:
    """순위 합치기: 점수 크기는 버리고 1/(k+순위)만 더한다."""
    total: dict[str, float] = {}
    for ranking in rankings:
        for place, (doc_id, _) in enumerate(ranking, 1):
            total[doc_id] = total.get(doc_id, 0.0) + 1 / (k + place)
    return sorted(total.items(), key=lambda x: -x[1])


class Search:
    def __init__(self, docs: list[Doc] | None = None) -> None:
        self.docs = docs if docs is not None else load_docs()
        self.by_id = {d.id: d for d in self.docs}
        self.full = [f"{d.title}\n{d.text}" for d in self.docs]
        pairs = [(i, f"{d.title}\n{c}") for i, d in enumerate(self.docs) for c in chunk(d.text)]
        self.owner = np.array([i for i, _ in pairs])
        self.chunks = [c for _, c in pairs]
        self.kiwi = KiwiTokenizer()

    @cached_property
    def _bm25(self) -> BM25:
        return BM25([self.kiwi(t) for t in self.full])

    @cached_property
    def _bm25_space(self) -> BM25:
        return BM25([t.split() for t in self.full])

    @cached_property
    def _e5(self) -> E5:
        return E5()

    def _vectors(self, texts: list[str]) -> np.ndarray:
        """벡터를 numpy 파일에 저장해 두고, 문서가 바뀌면 다시 만든다."""
        key = hashlib.sha256("\0".join(texts).encode()).hexdigest()
        path = ROOT / "index" / f"{key[:16]}.npy"
        if path.exists():
            return np.load(path)
        vectors = self._e5.encode(texts, "passage")
        path.parent.mkdir(exist_ok=True)
        np.save(path, vectors)
        return vectors

    @cached_property
    def _full_vectors(self) -> np.ndarray:
        return self._vectors(self.full)

    @cached_property
    def _chunk_vectors(self) -> np.ndarray:
        return self._vectors(self.chunks)

    def _ranked(self, scores: np.ndarray, floor: float = -math.inf) -> Ranking:
        order = np.argsort(-scores, kind="stable")
        return [(self.docs[i].id, float(scores[i])) for i in order if scores[i] > floor]

    def bm25_space(self, q: str) -> Ranking:
        return self._ranked(self._bm25_space.scores(q.split()), 0)

    def bm25(self, q: str) -> Ranking:
        return self._ranked(self._bm25.scores(self.kiwi(q)), 0)

    def e5(self, q: str) -> Ranking:
        return self._ranked(self._full_vectors @ self._e5.encode([q], "query")[0])

    def e5_chunk(self, q: str) -> Ranking:
        best = np.full(len(self.docs), -1.0)
        np.maximum.at(best, self.owner, self._chunk_vectors @ self._e5.encode([q], "query")[0])
        return self._ranked(best)

    def hybrid(self, q: str) -> Ranking:
        return rrf([self.bm25(q), self.e5(q)])


    def hybrid_syn(self, q: str) -> Ranking:
        return self.hybrid(expand(q))


# 이름 → (쓰는 문서, 검색 방법). all: 전부, current: 옛 문서 모두 뺌, rules: 옛 상품은 남기고 나머지 옛 문서만 뺌
METHODS: dict[str, tuple[str, str]] = {
    "bm25_space": ("all", "bm25_space"),
    "bm25": ("all", "bm25"),
    "e5": ("all", "e5"),
    "e5_chunk": ("all", "e5_chunk"),
    "hybrid": ("all", "hybrid"),
    "bm25_current": ("current", "bm25"),
    "e5_current": ("current", "e5"),
    "hybrid_current": ("current", "hybrid"),
    "hybrid_final": ("current", "hybrid_syn"),
    "bm25_rules": ("rules", "bm25"),
    "hybrid_rules": ("rules", "hybrid"),
    "hybrid_rules_syn": ("rules", "hybrid_syn"),
}


@cache
def _engine(corpus: str) -> Search:
    docs = load_docs()
    return Search(docs if corpus == "all" else current_docs(docs, keep_products=corpus == "rules"))


def rank(query: str, method: str) -> Ranking:
    corpus, name = METHODS[method]
    return getattr(_engine(corpus), name)(query)


def search(query: str, k: int = 3, method: str = "hybrid_rules_syn") -> dict[str, object]:
    """다른 프로그램이 부를 함수. answerable이 False면 '자료에 답이 없을 수 있음'."""
    ranking = rank(query, method)
    threshold = json.loads(THRESHOLDS.read_text())[method]
    docs = _engine(METHODS[method][0]).by_id
    current = {d.id for d in current_docs(load_docs())}
    return {
        "query": query,
        "method": method,
        "answerable": bool(ranking) and ranking[0][1] >= threshold,
        "threshold": threshold,
        "results": [
            {"id": i, "title": docs[i].title, "date": docs[i].date, "outdated": i not in current, "score": s, "text": docs[i].text}
            for i, s in ranking[:k]
        ],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("query", nargs="?", help="없으면 표준 입력을 한 줄에 질문 하나씩 읽는다(모델을 한 번만 읽음)")
    parser.add_argument("--k", type=int, default=3)
    parser.add_argument("--method", choices=METHODS, default="hybrid_rules_syn")
    args = parser.parse_args()
    for line in [args.query] if args.query else sys.stdin:
        if line.strip():
            print(json.dumps(search(line.strip(), args.k, args.method), ensure_ascii=False), flush=True)
