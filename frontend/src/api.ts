export interface DocumentInfo {
  filename: string;
  chunk_count: number;
  uploaded_at: string;
}

export interface SourceCitation {
  filename: string;
  section: string;
  score: number;
  snippet: string;
}

export type ModelMode = 'qwen' | 'ollama_live' | 'custom_port';

export interface ModelStatus {
  mode: ModelMode;
  model: string | null;
  available: boolean;
  detail: string;
  port: number;
}

export async function fetchModelStatus(mode: ModelMode, port?: number): Promise<ModelStatus> {
  const params = new URLSearchParams({ mode });
  if (mode === 'custom_port' && port) {
    params.set('port', String(port));
  }
  const res = await fetch(`/api/model/status?${params.toString()}`);
  if (!res.ok) throw new Error('Failed to check model status');
  return res.json();
}

export async function fetchDocuments(): Promise<DocumentInfo[]> {
  const res = await fetch('/api/documents');
  if (!res.ok) throw new Error('Failed to fetch documents');
  const data = await res.json();
  return data.documents;
}

export async function uploadDocx(file: File): Promise<{ filename: string; chunks_indexed: number }> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await fetch('/api/documents/upload', {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Upload failed');
  }
  return res.json();
}

export async function deleteDocx(filename: string): Promise<void> {
  const res = await fetch(`/api/documents/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete document');
}

export async function streamChat(
  query: string,
  sourceFilter: string | null,
  onSources: (sources: SourceCitation[]) => void,
  onToken: (token: string) => void,
  onDone: () => void,
  modelMode: ModelMode = 'qwen',
  customPort?: number
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      top_k: 5,
      source_filter: sourceFilter || null,
      model_mode: modelMode,
      custom_port: modelMode === 'custom_port' && customPort ? customPort : null,
    }),
  });

  if (!res.ok || !res.body) {
    throw new Error('Failed to connect to chat stream');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() || '';

    for (const rawEvent of events) {
      const line = rawEvent.trim();
      if (!line.startsWith('data: ')) continue;
      const payload = JSON.parse(line.slice(6));

      if (payload.type === 'sources') {
        onSources(payload.sources);
      } else if (payload.type === 'token') {
        onToken(payload.content);
      } else if (payload.type === 'done') {
        onDone();
      }
    }
  }
}