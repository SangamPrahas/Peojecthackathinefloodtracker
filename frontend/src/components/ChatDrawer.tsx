import { useEffect, useRef, useState } from "react";
import { MessageCircle, RotateCcw, Send, Trash2, X } from "lucide-react";
import { api, streamChatMessage } from "../api";
import { t } from "../i18n";
import { useAppStore } from "../store";
import type { ChatMessageItem, Role } from "../types";

function renderText(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, idx) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={idx} className="font-semibold text-white">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function suggestedPrompts(role: Role): string[] {
  if (role === "admin") {
    return [
      "Summarise live dashboard",
      "List open tasks",
      "Explain priority for request #1",
    ];
  }
  return [
    "What is my request status?",
    "Nearest approved water supplies?",
    "List my open tasks",
  ];
}

export function ChatDrawer() {
  const { user, lang, chatOpen, setChatOpen, addToast } = useAppStore();
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamTools, setStreamTools] = useState<string[]>([]);
  const [streamText, setStreamText] = useState("");
  const [streamBasic, setStreamBasic] = useState<boolean | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!user || !chatOpen) return;
    void api.chatHistory().then(setMessages).catch(() => {});
  }, [user, chatOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streamText, chatOpen]);

  if (!user) return null;

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || streaming) return;
    setLastFailedPrompt(null);
    setInput("");

    setMessages((prev) => [
      ...prev,
      { id: Date.now(), role: "user", content: trimmed, tools_used: [], basic_mode: false },
    ]);
    setStreaming(true);
    setStreamTools([]);
    setStreamText("");
    setStreamBasic(null);

    try {
      let accText = "";
      const tools: string[] = [];
      let isBasic = false;
      let finalId = Date.now() + 1;

      await streamChatMessage(trimmed, lang, {
        onMeta: (m) => {
          isBasic = m.basic_mode;
          setStreamBasic(m.basic_mode);
        },
        onTool: (label) => {
          tools.push(label);
          setStreamTools([...tools]);
        },
        onToken: (tok) => {
          accText += tok;
          setStreamText(accText);
        },
        onDone: (d) => {
          finalId = d.message_id;
          isBasic = d.basic_mode;
          if (d.text) accText = d.text;
        },
      });

      setMessages((prev) => [
        ...prev,
        {
          id: finalId,
          role: "assistant",
          content: accText || "I don't know.",
          tools_used: tools,
          basic_mode: isBasic,
        },
      ]);
    } catch (e) {
      setLastFailedPrompt(trimmed);
      addToast(e instanceof Error ? e.message : "Assistant error", "err");
    } finally {
      setStreaming(false);
      setStreamText("");
      setStreamTools([]);
    }
  };

  const clearHistory = async () => {
    if (!window.confirm("Clear your chat history?")) return;
    try {
      await api.clearChatHistory();
      setMessages([]);
    } catch (e) {
      addToast(e instanceof Error ? e.message : "Could not clear chat", "err");
    }
  };

  const chips = suggestedPrompts(user.role);

  return (
    <>
      {!chatOpen && (
        <button
          type="button"
          onClick={() => setChatOpen(true)}
          className="fixed bottom-16 md:bottom-5 right-5 z-[850] inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-teal-500 hover:bg-teal-400 text-slate-950 font-semibold text-xs shadow-xl cursor-pointer"
        >
          <MessageCircle className="w-4 h-4" />
          <span>{t(lang, "askBtn")}</span>
        </button>
      )}

      {chatOpen && (
        <aside
          aria-label={t(lang, "askTitle")}
          className="fixed inset-y-0 right-0 z-[950] w-full sm:w-[400px] bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col"
        >
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white">{t(lang, "askTitle")}</span>
              {(streamBasic ?? messages[messages.length - 1]?.basic_mode) && (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px]">
                  {t(lang, "basicMode")}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={clearHistory}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Clear
              </button>
              <button
                type="button"
                onClick={() => setChatOpen(false)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" /> Close
              </button>
            </div>
          </div>

          <div className="px-4 py-2 bg-rose-950/35 border-b border-rose-500/20 text-xs text-rose-200">
            {t(lang, "footer112")}
          </div>

          <div className="px-3 py-2 border-b border-slate-800 flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <button
                key={c}
                type="button"
                disabled={streaming}
                onClick={() => sendPrompt(c)}
                className="px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-teal-200 cursor-pointer"
              >
                {c}
              </button>
            ))}
          </div>

          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 && !streaming && (
              <div className="text-xs text-slate-400 text-center py-8">
                Ask about your requests, supplies, or tasks.
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
              >
                {m.role === "assistant" && m.tools_used?.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-1">
                    {m.tools_used.map((chip, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono text-teal-300"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                )}
                <div
                  className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                    m.role === "user"
                      ? "bg-teal-500 text-slate-950 font-medium"
                      : "bg-slate-900 border border-slate-800 text-slate-200"
                  }`}
                >
                  {renderText(m.content)}
                </div>
              </div>
            ))}

            {streaming && (
              <div className="flex flex-col items-start space-y-1">
                {streamTools.map((chip, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono text-teal-300"
                  >
                    {chip}
                  </span>
                ))}
                <div className="max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs bg-slate-900 border border-slate-800 text-slate-200">
                  {streamText ? renderText(streamText) : "Checking..."}
                </div>
              </div>
            )}

            {lastFailedPrompt && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-2.5 text-xs text-rose-200 flex items-center justify-between">
                <span>Could not send message.</span>
                <button
                  type="button"
                  onClick={() => sendPrompt(lastFailedPrompt)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-500/30 text-white cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Retry
                </button>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendPrompt(input);
            }}
            className="p-3 border-t border-slate-800 flex items-center gap-2"
          >
            <input
              type="text"
              maxLength={2000}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t(lang, "askPlaceholder")}
              className="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" /> Send
            </button>
          </form>
        </aside>
      )}
    </>
  );
}
