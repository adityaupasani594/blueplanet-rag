from pathlib import Path
from typing import Any
from docx import Document
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph


def _table_to_markdown(table: Table) -> str:
    # Converts a python-docx Table into a clean Markdown table.
    rows = []
    for row in table.rows:
        # Replace internal newlines in cells so Markdown rows don't break
        cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
        rows.append(cells)

    if not rows:
        return ""

    header = "| " + " | ".join(rows[0]) + " |"
    separator = "| " + " | ".join(["---"] * len(rows[0])) + " |"
    body = ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join([header, separator, *body])


def _split_oversized_text(text: str, max_chars: int = 2000, overlap: int = 250) -> list[str]:
    # Splits long sections with overlap while trying to break on paragraph boundaries.
    if len(text) <= max_chars:
        return [text]

    chunks = []
    start = 0
    while start < len(text):
        end = start + max_chars
        if end < len(text):
            # Prefer breaking on a double newline or single newline
            split_idx = text.rfind("\n\n", start, end)
            if split_idx == -1:
                split_idx = text.rfind("\n", start, end)
            if split_idx > start + (max_chars // 2):
                end = split_idx

        chunks.append(text[start:end].strip())
        if end >= len(text):
            break
        start = max(end - overlap, start + 1)

    return [c for c in chunks if c]


def parse_docx(file_path: str | Path, max_chars: int = 2000, overlap: int = 250) -> list[dict[str, Any]]:
    """
    Parses a .docx file in exact document order, grouping text and Markdown tables
    under their active heading hierarchy and returning retrieval-ready chunks.
    """
    path = Path(file_path)
    doc = Document(str(path))
    filename = path.name

    heading_stack: dict[int, str] = {}
    sections: list[dict[str, Any]] = []
    current_lines: list[str] = []

    def current_section_path() -> str:
        if not heading_stack:
            return "General"
        return " > ".join(heading_stack[lvl] for lvl in sorted(heading_stack))

    def flush_section():
        nonlocal current_lines
        body = "\n\n".join(line for line in current_lines if line.strip()).strip()
        if body:
            sections.append({
                "section": current_section_path(),
                "content": body,
            })
        current_lines = []

    # Walk XML body children in exact document order
    for child in doc.element.body.iterchildren():
        if isinstance(child, CT_P):
            para = Paragraph(child, doc)
            text = para.text.strip()
            if not text:
                continue

            style_name = para.style.name if para.style else ""
            if style_name.startswith("Heading"):
                flush_section()
                # Extract heading level (e.g., "Heading 2" -> 2)
                parts = style_name.split()
                level = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 1
                heading_stack[level] = text
                # Clear deeper subheadings when a higher-level heading appears
                for deeper in [k for k in heading_stack if k > level]:
                    del heading_stack[deeper]
            else:
                current_lines.append(text)

        elif isinstance(child, CT_Tbl):
            table = Table(child, doc)
            md_table = _table_to_markdown(table)
            if md_table:
                current_lines.append(md_table)

    flush_section()

    # Build final chunks with contextual headers prepended
    chunks: list[dict[str, Any]] = []
    chunk_index = 0
    for sec in sections:
        sub_chunks = _split_oversized_text(sec["content"], max_chars=max_chars, overlap=overlap)
        for sub in sub_chunks:
            contextual_text = f"[Document: {filename} | Section: {sec['section']}]\n{sub}"
            chunks.append({
                "id": f"{filename}::chunk_{chunk_index}",
                "text": contextual_text,
                "metadata": {
                    "source": filename,
                    "section": sec["section"],
                    "chunk_index": chunk_index,
                },
            })
            chunk_index += 1

    return chunks