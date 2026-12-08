from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import chromadb
import ollama

CHROMA_DIR = Path(__file__).resolve().parent.parent / "chroma_db"
COLLECTION_NAME = "blueplanet_docs"
EMBED_MODEL = "nomic-embed-text"

# Initialize persistent local ChromaDB client
_client = chromadb.PersistentClient(path=str(CHROMA_DIR))
_collection = _client.get_or_create_collection(
    name=COLLECTION_NAME,
    metadata={"hnsw:space": "cosine"},
)


def _embed_texts(texts: list[str]) -> list[list[float]]:
    """Generates dense embeddings for a list of strings using Ollama."""
    if not texts:
        return []
    response = ollama.embed(model=EMBED_MODEL, input=texts)
    return response["embeddings"]


def index_chunks(chunks: list[dict[str, Any]]) -> int:
    """
    Replaces any existing chunks for the document and indexes the new chunks
    into ChromaDB with timestamp metadata.
    """
    if not chunks:
        return 0

    source_filename = chunks[0]["metadata"]["source"]
    # Remove stale chunks if the same file is re-uploaded
    delete_document(source_filename)

    uploaded_at = datetime.now(timezone.utc).isoformat()
    ids = [c["id"] for c in chunks]
    documents = [c["text"] for c in chunks]
    metadatas = [{**c["metadata"], "uploaded_at": uploaded_at} for c in chunks]
    embeddings = _embed_texts(documents)

    _collection.upsert(
        ids=ids,
        documents=documents,
        embeddings=embeddings,
        metadatas=metadatas,
    )
    return len(chunks)


def search_chunks(query: str, top_k: int = 5, source_filter: str | None = None) -> list[dict[str, Any]]:
    """Embeds a user query and retrieves the top_k most relevant chunks."""
    if _collection.count() == 0:
        return []

    query_embedding = _embed_texts([query])[0]
    where_clause = {"source": source_filter} if source_filter else None

    results = _collection.query(
        query_embeddings=[query_embedding],
        n_results=min(top_k, _collection.count()),
        where=where_clause,
        include=["documents", "metadatas", "distances"],
    )

    hits: list[dict[str, Any]] = []
    docs = results.get("documents", [[]])[0]
    metas = results.get("metadatas", [[]])[0]
    dists = results.get("distances", [[]])[0]

    for doc, meta, dist in zip(docs, metas, dists):
        hits.append({
            "text": doc,
            "source": meta.get("source", "Unknown"),
            "section": meta.get("section", "General"),
            "chunk_index": meta.get("chunk_index", 0),
            # Convert cosine distance (0..2) into a 0..1 similarity score
            "score": round(max(0.0, 1.0 - dist), 4),
        })

    return hits


def list_documents() -> list[dict[str, Any]]:
    """Returns a deduplicated summary of all indexed documents and their chunk counts."""
    if _collection.count() == 0:
        return []

    records = _collection.get(include=["metadatas"])
    doc_map: dict[str, dict[str, Any]] = {}

    for meta in records.get("metadatas", []):
        src = meta.get("source", "Unknown")
        if src not in doc_map:
            doc_map[src] = {
                "filename": src,
                "chunk_count": 0,
                "uploaded_at": meta.get("uploaded_at", ""),
            }
        doc_map[src]["chunk_count"] += 1

    return sorted(doc_map.values(), key=lambda x: x["uploaded_at"], reverse=True)


def delete_document(filename: str) -> bool:
    """Deletes all chunks belonging to a given filename from ChromaDB."""
    existing = _collection.get(where={"source": filename})
    ids = existing.get("ids", [])
    if not ids:
        return False
    _collection.delete(ids=ids)
    return True