import { memo, useState } from "react";
import { ChevronRight, Compass, HelpCircle, Radio, X } from "lucide-react";

export interface GuideStep {
  title: string;
  hint: string;
  actionLabel: string;
  onAction: () => void;
}

interface QuickGuideBarProps {
  role: "admin" | "user";
  steps: GuideStep[];
  liveSync: boolean;
  onToggleLiveSync: () => void;
  lastSyncedAt: Date;
}

export const QuickGuideBar = memo(function QuickGuideBar({
  role,
  steps,
  liveSync,
  onToggleLiveSync,
  lastSyncedAt,
}: QuickGuideBarProps) {
  const [hidden, setHidden] = useState(false);

  return (
    <div className="space-y-2">
      {/* Live 1-Second Telemetry Strip + Guide Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleLiveSync}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium cursor-pointer ${
              liveSync
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                : "bg-slate-900 border-slate-700 text-slate-400"
            }`}
          >
            <Radio className={`w-3.5 h-3.5 ${liveSync ? "animate-pulse" : ""}`} />
            <span>{liveSync ? "1s Live Sync ON" : "Live Sync Paused"}</span>
          </button>
          <span className="font-mono text-[11px] text-slate-400">
            Updated {lastSyncedAt.toLocaleTimeString()}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setHidden((h) => !h)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-teal-300 hover:bg-slate-800 cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5" />
          <span>{hidden ? "Show quick guide" : "Hide quick guide"}</span>
        </button>
      </div>

      {/* Collapsible 3-Step Workflow Guide */}
      {!hidden && (
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              <Compass className="w-4 h-4 text-teal-300" />
              {role === "admin" ? "Quick Command Guide (3 Steps)" : "How ReliefMesh Works (3 Easy Steps)"}
            </span>
            <button
              type="button"
              onClick={() => setHidden(true)}
              aria-label="Dismiss guide"
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {steps.map((st, idx) => (
              <button
                key={st.title}
                type="button"
                onClick={st.onAction}
                className="text-left rounded-lg border border-slate-800 bg-slate-950 hover:border-teal-500/50 p-3 space-y-1 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    {idx + 1}. {st.title}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-teal-300 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </div>
                <p className="text-[11px] text-slate-400 line-clamp-1">{st.hint}</p>
                <div className="text-[11px] font-medium text-teal-300">{st.actionLabel}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
