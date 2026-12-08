import json
from typing import Any, Generator, Literal
import httpx
import ollama
from app.vector_store import search_chunks

CHAT_MODEL = "qwen2.5:7b"
ModelMode = Literal["qwen", "ollama_live", "custom_port"]

SYSTEM_PROMPT = """You are a precise internal knowledge base assistant for BluePlanet Infosolutions.
Answer the user's question using ONLY the provided <context> blocks.

Strict Rules:
1. Do NOT use outside knowledge, assumptions, or extrapolations.
2. If the answer cannot be found in the <context> blocks, state clearly: "I could not find this information in the uploaded documents."
3. Cite your sources inline using the exact format [Filename - Section] at the end of relevant sentences or bullet points.
4. Preserve Markdown tables, lists, and exact numbers/terminology when present in the context.
5. Keep answers concise, clear, and well-structured."""


def _build_context_block(chunks: list[dict[str, Any]]) -> str:
    formatted = []
    for idx, chunk in enumerate(chunks, start=1):
        formatted.append(
            f"<source id=\"{idx}\" filename=\"{chunk['source']}\" section=\"{chunk['section']}\">\n"
            f"{chunk['text']}\n"
            f"</source>"
        )
    return "\n\n".join(formatted)


def _extract_model_name(entry: Any) -> str | None:
    if isinstance(entry, dict):
        return entry.get("model") or entry.get("name") or entry.get("id")
    return getattr(entry, "model", None) or getattr(entry, "name", None) or getattr(entry, "id", None)


def resolve_ollama_live_model() -> tuple[str | None, str]:
    """
    Returns (model_name, source_detail) for whatever is currently live in Ollama.
    Checks running models (ollama.ps()) first, then falls back to installed models (ollama.list()).
    """
    try:
        ps_res = ollama.ps()
        running = ps_res.get("models", []) if isinstance(ps_res, dict) else getattr(ps_res, "models", [])
        for item in running:
            name = _extract_model_name(item)
            if name and "embed" not in name.lower():
                return name, "Loaded in Ollama"
    except Exception as exc:
        return None, f"Ollama unreachable: {exc}"

    try:
        list_res = ollama.list()
        installed = list_res.get("models", []) if isinstance(list_res, dict) else getattr(list_res, "models", [])
        for item in installed:
            name = _extract_model_name(item)
            if name and "embed" not in name.lower():
                return name, "Available in Ollama (idle)"
        return None, "No chat models found in Ollama"
    except Exception as exc:
        return None, f"Ollama unreachable: {exc}"


def resolve_custom_port_model(port: int) -> tuple[str | None, str]:
    """
    Probes an OpenAI-compatible server at http://127.0.0.1:<port>/v1/models
    and returns the first live model ID.
    """
    url = f"http://127.0.0.1:{port}/v1/models"
    try:
        with httpx.Client(timeout=2.5) as client:
            resp = client.get(url)
            resp.raise_for_status()
            data = resp.json()
        models = data.get("data", [])
        if models and isinstance(models, list):
            model_id = models[0].get("id")
            if model_id:
                return model_id, f"Live on port {port}"
        return "local-model", f"Server live on port {port}"
    except Exception as exc:
        return None, f"No OpenAI-compatible server on port {port} ({exc.__class__.__name__})"


def get_model_status(mode: ModelMode, port: int | None = None) -> dict[str, Any]:
    if mode == "qwen":
        return {
            "mode": mode,
            "model": CHAT_MODEL,
            "available": True,
            "detail": "Pinned Ollama model",
            "port": 11434,
        }
    if mode == "ollama_live":
        model, detail = resolve_ollama_live_model()
        return {
            "mode": mode,
            "model": model,
            "available": model is not None,
            "detail": detail,
            "port": 11434,
        }
    target_port = port or 1234
    model, detail = resolve_custom_port_model(target_port)
    return {
        "mode": mode,
        "model": model,
        "available": model is not None,
        "detail": detail,
        "port": target_port,
    }


def _stream_openai_compatible(
    port: int,
    model: str,
    messages: list[dict[str, str]],
) -> Generator[str, None, None]:
    url = f"http://127.0.0.1:{port}/v1/chat/completions"
    payload = {
        "model": model,
        "messages": messages,
        "temperature": 0.1,
        "stream": True,
    }
    with httpx.Client(timeout=120.0) as client:
        with client.stream("POST", url, json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line or not line.startswith("data: "):
                    continue
                data_str = line[6:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                    delta = chunk.get("choices", [{}])[0].get("delta", {})
                    token = delta.get("content", "")
                    if token:
                        yield token
                except json.JSONDecodeError:
                    continue


def stream_rag_response(
    query: str,
    top_k: int = 5,
    source_filter: str | None = None,
    model_mode: ModelMode = "qwen",
    custom_port: int | None = None,
) -> Generator[str, None, None]:
    """
    Retrieves relevant chunks, emits a 'sources' SSE event first,
    then streams 'token' SSE events from the configured local model, and ends with 'done'.
    """
    hits = search_chunks(query=query, top_k=top_k, source_filter=source_filter)

    sources_payload = [
        {
            "filename": h["source"],
            "section": h["section"],
            "score": h["score"],
            "snippet": h["text"][:280] + ("..." if len(h["text"]) > 280 else ""),
        }
        for h in hits
    ]
    yield f"data: {json.dumps({'type': 'sources', 'sources': sources_payload})}\n\n"

    if not hits:
        msg = "No documents have been indexed yet. Please upload at least one .docx file first."
        yield f"data: {json.dumps({'type': 'token', 'content': msg})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return

    context_block = _build_context_block(hits)
    user_message = f"<context>\n{context_block}\n</context>\n\nQuestion: {query}"
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_message},
    ]

    status = get_model_status(model_mode, custom_port)
    if not status["available"] or not status["model"]:
        err_msg = f"Model unavailable: {status['detail']}."
        yield f"data: {json.dumps({'type': 'token', 'content': err_msg})}\n\n"
        yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return

    resolved_model = status["model"]

    try:
        if model_mode == "custom_port":
            for token in _stream_openai_compatible(status["port"], resolved_model, messages):
                yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
        else:
            stream = ollama.chat(
                model=resolved_model,
                messages=messages,
                options={"temperature": 0.1},
                stream=True,
            )
            for part in stream:
                token = part.get("message", {}).get("content", "")
                if token:
                    yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
    except Exception as exc:
        err_msg = f"\n\nError streaming from `{resolved_model}`: {exc}"
        yield f"data: {json.dumps({'type': 'token', 'content': err_msg})}\n\n"

    yield f"data: {json.dumps({'type': 'done'})}\n\n"
