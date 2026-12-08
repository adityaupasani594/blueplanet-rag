# BluePlanet KB — Document Knowledge Assistant

A local Retrieval-Augmented Generation (RAG) workspace for querying `.docx` Word documents with section-level citations, grounded responses, and configurable local LLM backends.

## Features

- **Structured `.docx` Ingestion**: Parses paragraphs and converts Word tables into Markdown tables while preserving active heading hierarchy (`python-docx`).
- **Local Vector Search**: Generates dense embeddings via Ollama (`nomic-embed-text`) and stores chunks in a persistent local ChromaDB (`backend/chroma_db`).
- **Grounded Streaming Chat**: Streams answers over Server-Sent Events (`text/event-stream`) with inline `[Filename - Section]` citations and expandable source cards showing similarity scores.
- **Document Scoping**: Click any indexed document in the sidebar to filter retrieval to that file, or query across all documents.
- **Flexible Local Model Switcher**:
  - **Qwen 2.5 7B**: Uses pinned `qwen2.5:7b` via Ollama.
  - **Live Ollama**: Auto-detects whichever non-embedding model is currently loaded (`ollama.ps()`) or available (`ollama.list()`) in Ollama (`localhost:11434`).
  - **Local Port**: Connects to any OpenAI-compatible local server (e.g. LM Studio on `:1234`, `llama.cpp` on `:8080`, vLLM) via `/v1/models` and `/v1/chat/completions`.

## Project Structure

```text
blueplanet-rag/
├── backend/
│   ├── app/
│   │   ├── main.py          # FastAPI routes & SSE chat endpoint
│   │   ├── parser.py        # .docx text & Markdown table chunker
│   │   ├── rag.py           # Retrieval, prompt grounding & LLM streaming
│   │   └── vector_store.py  # ChromaDB + Ollama embedding store
│   └── requirements.txt
└── frontend/
    ├── src/
    │   ├── App.tsx          # Workspace UI, sidebar, chat & model switcher
    │   ├── App.css          # Layout and component styles
    │   └── api.ts           # API client & SSE stream parser
    └── vite.config.ts       # Proxies /api to http://127.0.0.1:8000
```

## Prerequisites

- **Python** 3.12+
- **Node.js** 18+
- **Ollama** running locally with the required models pulled:
  ```bash
  ollama pull nomic-embed-text
  ollama pull qwen2.5:7b
  ```

## Getting Started

### 1. Backend (FastAPI)

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install fastapi uvicorn python-docx chromadb ollama httpx python-multipart
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Vite proxies `/api/*` requests to `http://127.0.0.1:8000`.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/model/status` | Probe active model (`mode=qwen\|ollama_live\|custom_port`, optional `port`) |
| `POST` | `/api/documents/upload` | Upload, parse, and index a `.docx` file |
| `GET` | `/api/documents` | List indexed documents with chunk counts and timestamps |
| `DELETE` | `/api/documents/{filename}` | Remove a document from ChromaDB and disk |
| `POST` | `/api/chat` | Stream `sources`, `token`, and `done` SSE events for a query |
