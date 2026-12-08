import shutil
from pathlib import Path
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from app.parser import parse_docx
from app.rag import ModelMode, get_model_status, stream_rag_response
from app.vector_store import delete_document, index_chunks, list_documents

UPLOAD_DIR = Path(__file__).resolve().parent.parent / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="BluePlanet Infosolutions RAG API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Tighten to your frontend origin in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatRequest(BaseModel):
    query: str = Field(..., min_length=1)
    top_k: int = Field(default=5, ge=1, le=12)
    source_filter: str | None = None
    model_mode: ModelMode = "qwen"
    custom_port: int | None = Field(default=None, ge=1, le=65535)


@app.get("/api/health")
def health_check():
    return {"status": "ok"}


@app.get("/api/model/status")
def model_status(
    mode: ModelMode = "qwen",
    port: int | None = Query(default=None, ge=1, le=65535),
):
    return get_model_status(mode=mode, port=port)


@app.post("/api/documents/upload")
async def upload_document(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(status_code=400, detail="Only .docx files are supported.")

    safe_name = Path(file.filename).name
    dest_path = UPLOAD_DIR / safe_name

    with dest_path.open("wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        chunks = parse_docx(dest_path)
        if not chunks:
            raise HTTPException(status_code=422, detail="No extractable text or tables found in document.")
        indexed_count = index_chunks(chunks)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to process document: {exc}")

    return {
        "filename": safe_name,
        "chunks_indexed": indexed_count,
        "message": f"Successfully indexed {indexed_count} chunks from {safe_name}.",
    }


@app.get("/api/documents")
def get_documents():
    return {"documents": list_documents()}


@app.delete("/api/documents/{filename}")
def remove_document(filename: str):
    safe_name = Path(filename).name
    deleted = delete_document(safe_name)
    file_path = UPLOAD_DIR / safe_name
    if file_path.exists():
        file_path.unlink()

    if not deleted:
        raise HTTPException(status_code=404, detail=f"Document '{safe_name}' not found.")

    return {"filename": safe_name, "deleted": True}


@app.post("/api/chat")
def chat_endpoint(payload: ChatRequest):
    return StreamingResponse(
        stream_rag_response(
            query=payload.query,
            top_k=payload.top_k,
            source_filter=payload.source_filter,
            model_mode=payload.model_mode,
            custom_port=payload.custom_port,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    )