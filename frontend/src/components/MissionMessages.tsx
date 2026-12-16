import { memo, useEffect, useState } from "react";
import { MessageSquare, Send } from "lucide-react";
import { api } from "../api";
import { formatAge } from "../i18n";
import type { MissionMessageRow } from "../types";

interface MissionMessagesProps {
  missionId: number;
  refreshSignal: number;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

export const MissionMessages = memo(function MissionMessages({ missionId, refreshSignal, onToast }: MissionMessagesProps) {
  const [msgs, setMsgs] = useState<MissionMessageRow[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const loadMsgs = async () => {
    try {
      const list = await api.missionMessages(missionId);
      setMsgs(list);
    } catch {
      // ignore if inaccessible
    }
  };

  useEffect(() => {
    void loadMsgs();
  }, [missionId, refreshSignal]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    try {
      const created = await api.sendMissionMessage(missionId, trimmed);
      setMsgs((prev) => [...prev, created]);
      setText("");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not send message", "err");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2.5 text-xs">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 font-semibold text-white">
          <MessageSquare className="w-3.5 h-3.5 text-teal-300" />
          Delivery Team Chat (#{missionId})
        </span>
        <span className="text-[10px] text-slate-400">{msgs.length} messages</span>
      </div>

      <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
        {msgs.length === 0 ? (
          <div className="text-[11px] text-slate-500 py-2 text-center">
            No messages yet. Send updates to command or the driver.
          </div>
        ) : (
          msgs.map((m) => (
            <div
              key={m.id}
              className="rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 space-y-0.5"
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-semibold text-teal-300">
                  {m.sender_name} ({m.sender_role})
                </span>
                <span className="text-slate-500">{formatAge(m.created_at)}</span>
              </div>
              <div className="text-slate-200">{m.body}</div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={send} className="flex items-center gap-2">
        <input
          type="text"
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Send delivery update..."
          className="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
        >
          <Send className="w-3 h-3" /> Send
        </button>
      </form>
    </div>
  );
});
