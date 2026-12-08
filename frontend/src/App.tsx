import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  FileText,
  Upload,
  Trash2,
  Send,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Loader2,
  Filter,
  X,
  Copy,
  Check,
  Sparkles,
  Menu,
  RotateCcw,
  RefreshCw,
} from 'lucide-react';
import {
  type DocumentInfo,
  type ModelMode,
  type ModelStatus,
  type SourceCitation,
  deleteDocx,
  fetchDocuments,
  fetchModelStatus,
  streamChat,
  uploadDocx,
} from './api';
import './App.css';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: SourceCitation[];
  isStreaming?: boolean;
}

const STARTER_PROMPTS = [
  'Summarize the key takeaways across the documents',
  'What are the main requirements or action items?',
  'List any metrics, timelines, or tables mentioned',
];

function formatDate(isoString: string): string {
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

export default function App() {
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [modelMode, setModelMode] = useState<ModelMode>(() => {
    const saved = localStorage.getItem('bp_model_mode');
    return saved === 'ollama_live' || saved === 'custom_port' ? saved : 'qwen';
  });
  const [customPortInput, setCustomPortInput] = useState<string>(() => {
    return localStorage.getItem('bp_custom_port') || '1234';
  });
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [isCheckingModel, setIsCheckingModel] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const loadDocs = async () => {
    try {
      const docs = await fetchDocuments();
      setDocuments(docs);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    loadDocs();
  }, []);

  const parsedPort = (() => {
    const n = Number.parseInt(customPortInput, 10);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : 1234;
  })();

  const refreshModelStatus = async (mode: ModelMode, port: number) => {
    setIsCheckingModel(true);
    try {
      const status = await fetchModelStatus(mode, port);
      setModelStatus(status);
    } catch {
      setModelStatus({
        mode,
        model: null,
        available: false,
        detail: 'Backend unreachable',
        port,
      });
    } finally {
      setIsCheckingModel(false);
    }
  };

  useEffect(() => {
    localStorage.setItem('bp_model_mode', modelMode);
    localStorage.setItem('bp_custom_port', customPortInput);
    const timer = setTimeout(() => {
      refreshModelStatus(modelMode, parsedPort);
    }, modelMode === 'custom_port' ? 250 : 0);
    return () => clearTimeout(timer);
  }, [modelMode, customPortInput, parsedPort]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  const processUpload = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setUploadError('Please upload a .docx Word document.');
      return;
    }

    setIsUploading(true);
    setUploadError(null);
    try {
      await uploadDocx(file);
      await loadDocs();
    } catch (err: any) {
      setUploadError(err.message || 'Error uploading file');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processUpload(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isUploading) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (isUploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) await processUpload(file);
  };

  const handleDelete = async (filename: string) => {
    try {
      await deleteDocx(filename);
      if (selectedDoc === filename) setSelectedDoc(null);
      await loadDocs();
    } catch (err) {
      console.error(err);
    }
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isQuerying) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: trimmed,
    };
    const assistantId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      sources: [],
      isStreaming: true,
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setInput('');
    setIsQuerying(true);

    try {
      await streamChat(
        trimmed,
        selectedDoc,
        (sources) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, sources } : m))
          );
        },
        (token) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, content: m.content + token } : m
            )
          );
        },
        () => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m))
          );
        },
        modelMode,
        parsedPort
      );
    } catch {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content:
                  'Error communicating with the local RAG API. Ensure FastAPI and Ollama are running.',
                isStreaming: false,
              }
            : m
        )
      );
    } finally {
      setIsQuerying(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendMessage(input);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const toggleSources = (msgId: string) => {
    setExpandedSources((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const handleCopy = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(msgId);
      setTimeout(() => {
        setCopiedId((prev) => (prev === msgId ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleClearChat = () => {
    if (isQuerying) return;
    setMessages([]);
    setExpandedSources({});
  };

  return (
    <div className="app-layout">
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar: Knowledge Base Documents */}
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-header">
          <div className="brand">
            <div className="brand-icon">
              <BookOpen size={18} />
            </div>
            <div>
              <h2>BluePlanet KB</h2>
              <span className="brand-subtitle">Local RAG Workspace</span>
            </div>
          </div>
          <button
            className="mobile-close-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>

        <div
          className={`upload-dropzone ${isDragging ? 'dragging' : ''} ${isUploading ? 'uploading' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx"
            onChange={handleFileUpload}
            hidden
          />
          <button
            type="button"
            className="upload-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
          >
            {isUploading ? <Loader2 size={16} className="spin" /> : <Upload size={16} />}
            <span>{isUploading ? 'Indexing .docx...' : 'Upload .docx'}</span>
          </button>
          <p className="upload-hint">or drag and drop a Word file here</p>
          {uploadError && <p className="error-text">{uploadError}</p>}
        </div>

        <div className="doc-list-header">
          <span>
            Indexed Documents <span className="doc-count-badge">{documents.length}</span>
          </span>
          {selectedDoc && (
            <button
              type="button"
              className="clear-filter"
              onClick={() => setSelectedDoc(null)}
            >
              Show all
            </button>
          )}
        </div>

        <ul className="doc-list">
          {documents.length === 0 && (
            <li className="empty-docs">
              <FileText size={24} strokeWidth={1.5} />
              <span>No .docx files indexed yet.</span>
              <span className="empty-docs-sub">Upload a document to start querying.</span>
            </li>
          )}
          {documents.map((doc) => {
            const isSelected = selectedDoc === doc.filename;
            const dateLabel = formatDate(doc.uploaded_at);
            return (
              <li
                key={doc.filename}
                className={`doc-item ${isSelected ? 'selected' : ''}`}
                onClick={() => setSelectedDoc(isSelected ? null : doc.filename)}
                title="Click to filter queries to this document"
              >
                <div className="doc-info">
                  <div className="doc-icon-wrap">
                    <FileText size={15} />
                  </div>
                  <div className="doc-text">
                    <div className="doc-name">{doc.filename}</div>
                    <div className="doc-meta">
                      <span>{doc.chunk_count} chunks</span>
                      {dateLabel && <span> · {dateLabel}</span>}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="delete-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(doc.filename);
                  }}
                  title="Remove document"
                  aria-label={`Remove ${doc.filename}`}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Main Chat Panel */}
      <main className="chat-panel">
        <header className="chat-header">
          <div className="header-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open documents sidebar"
            >
              <Menu size={18} />
            </button>
            <div>
              <h1>Document Knowledge Assistant</h1>
              <div className="model-badge">
                <span
                  className={`status-dot ${
                    isCheckingModel
                      ? 'checking'
                      : modelStatus?.available === false
                        ? 'offline'
                        : ''
                  }`}
                  aria-hidden="true"
                />
                <span className="model-status-text">
                  {isCheckingModel
                    ? 'Checking model...'
                    : modelStatus?.available && modelStatus.model
                      ? `${modelStatus.model} · ${modelStatus.detail}`
                      : modelStatus?.detail || 'Local Model · Qwen 2.5 7B'}
                </span>
              </div>
            </div>
          </div>

          <div className="header-actions">
            <div className="model-switch-group" role="group" aria-label="Model source">
              <button
                type="button"
                className={`switch-pill ${modelMode === 'qwen' ? 'active' : ''}`}
                onClick={() => setModelMode('qwen')}
                disabled={isQuerying}
              >
                Qwen 2.5 7B
              </button>
              <button
                type="button"
                className={`switch-pill ${modelMode === 'ollama_live' ? 'active' : ''}`}
                onClick={() => setModelMode('ollama_live')}
                disabled={isQuerying}
                title="Use whichever model is currently loaded in Ollama (port 11434)"
              >
                Live Ollama
              </button>
              <button
                type="button"
                className={`switch-pill ${modelMode === 'custom_port' ? 'active' : ''}`}
                onClick={() => setModelMode('custom_port')}
                disabled={isQuerying}
                title="Connect to an OpenAI-compatible local server on a custom port"
              >
                Local Port
              </button>

              {modelMode === 'custom_port' && (
                <div className="port-input-wrap">
                  <span className="port-prefix">:</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={customPortInput}
                    onChange={(e) => setCustomPortInput(e.target.value)}
                    className="port-input"
                    aria-label="Local server port"
                    title="Port for OpenAI-compatible server (e.g. 1234 for LM Studio, 8080 for llama.cpp)"
                    disabled={isQuerying}
                  />
                  <button
                    type="button"
                    className="port-refresh-btn"
                    onClick={() => refreshModelStatus(modelMode, parsedPort)}
                    disabled={isCheckingModel}
                    aria-label="Refresh port status"
                    title="Re-check port"
                  >
                    <RefreshCw size={12} className={isCheckingModel ? 'spin' : ''} />
                  </button>
                </div>
              )}
            </div>

            {selectedDoc ? (
              <div className="filter-pill">
                <Filter size={13} />
                <span className="filter-pill-text">
                  Scoped to: <strong>{selectedDoc}</strong>
                </span>
                <button
                  type="button"
                  className="filter-pill-clear"
                  onClick={() => setSelectedDoc(null)}
                  aria-label="Clear document filter"
                  title="Clear document filter"
                >
                  <X size={13} />
                </button>
              </div>
            ) : (
              <div className="scope-indicator">All documents</div>
            )}

            {messages.length > 0 && (
              <button
                type="button"
                className="clear-chat-btn"
                onClick={handleClearChat}
                disabled={isQuerying}
                title="Clear conversation"
              >
                <RotateCcw size={14} />
                <span>New chat</span>
              </button>
            )}
          </div>
        </header>

        <div className="messages-container">
          <div className="messages-inner">
            {messages.length === 0 && (
              <div className="empty-chat">
                <div className="empty-chat-icon">
                  <Sparkles size={26} />
                </div>
                <h3>Ask anything about your Word documents</h3>
                <p>
                  Responses are grounded in your indexed <code>.docx</code> files with
                  section-level citations and similarity scores.
                </p>

                <div className="starter-prompts">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="starter-chip"
                      onClick={() => sendMessage(prompt)}
                      disabled={isQuerying}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => (
              <div key={msg.id} className={`message-row ${msg.role}`}>
                {msg.role === 'assistant' && (
                  <div className="assistant-avatar" aria-hidden="true">
                    <BookOpen size={15} />
                  </div>
                )}

                <div className="message-bubble">
                  {msg.role === 'user' ? (
                    <p>{msg.content}</p>
                  ) : (
                    <>
                      <div className="markdown-body">
                        {msg.content ? (
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {msg.content}
                          </ReactMarkdown>
                        ) : msg.isStreaming ? (
                          <div className="thinking-indicator">
                            <span className="thinking-dot" />
                            <span className="thinking-dot" />
                            <span className="thinking-dot" />
                            <span className="thinking-label">Searching &amp; thinking...</span>
                          </div>
                        ) : null}
                      </div>

                      {!msg.isStreaming && msg.content && (
                        <div className="message-actions">
                          <button
                            type="button"
                            className="copy-btn"
                            onClick={() => handleCopy(msg.id, msg.content)}
                            aria-label="Copy response"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check size={13} />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={13} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {msg.sources && msg.sources.length > 0 && (
                        <div className="sources-box">
                          <button
                            type="button"
                            className="sources-toggle"
                            onClick={() => toggleSources(msg.id)}
                          >
                            <span>Retrieved Sources ({msg.sources.length})</span>
                            {expandedSources[msg.id] ? (
                              <ChevronUp size={15} />
                            ) : (
                              <ChevronDown size={15} />
                            )}
                          </button>

                          {expandedSources[msg.id] && (
                            <div className="sources-list">
                              {msg.sources.map((src, i) => {
                                const pct = Math.round(src.score * 100);
                                const scoreTier =
                                  pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low';
                                return (
                                  <div key={i} className="source-card">
                                    <div className="source-title">
                                      <div className="source-meta">
                                        <strong>{src.filename}</strong>
                                        <span className="source-sep">·</span>
                                        <span className="source-section">{src.section}</span>
                                      </div>
                                      <span className={`score-tag ${scoreTier}`}>
                                        {pct}% match
                                      </span>
                                    </div>
                                    <p className="source-snippet">{src.snippet}</p>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
            <div ref={chatBottomRef} />
          </div>
        </div>

        <div className="composer-wrapper">
          <form className="chat-input-bar" onSubmit={handleSend}>
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                selectedDoc
                  ? `Ask a question about ${selectedDoc}...`
                  : 'Ask a question across all uploaded documents...'
              }
              disabled={isQuerying}
            />
            <button
              type="submit"
              disabled={isQuerying || !input.trim()}
              aria-label="Send message"
            >
              {isQuerying ? <Loader2 size={17} className="spin" /> : <Send size={17} />}
            </button>
          </form>
          <div className="composer-hint">
            <span>Enter to send · Shift+Enter for new line</span>
          </div>
        </div>
      </main>
    </div>
  );
}
