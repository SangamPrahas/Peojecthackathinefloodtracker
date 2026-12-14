import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api, setStoredTokens } from "../api";
import { t } from "../i18n";
import { useAppStore } from "../store";
import type { Lang } from "../types";

interface AuthGateProps {
  onAuthenticated: () => Promise<void>;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const { lang, setLang } = useAppStore();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const cleanEmail = email.trim().toLowerCase();
      const tokens =
        tab === "login"
          ? await api.login(cleanEmail, password)
          : await api.register({
              email: cleanEmail,
              password,
              name: name.trim(),
              phone: phone.trim() ? phone.trim() : null,
              lang,
            });
      setStoredTokens(tokens);
      await onAuthenticated();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1220] text-slate-100 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/85 p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-white">{t(lang, "appName")}</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Emergency help and supply coordination.
            </p>
          </div>
          <select
            aria-label="Language"
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
            className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-xs text-slate-200"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी</option>
            <option value="te">తెలుగు</option>
          </select>
        </div>

        <div className="flex rounded-lg bg-slate-950 p-1 border border-slate-800">
          <button
            type="button"
            onClick={() => {
              setTab("login");
              setErr(null);
            }}
            className={`flex-1 py-2 rounded-md text-xs font-medium transition cursor-pointer ${
              tab === "login" ? "bg-teal-500 text-slate-950 font-semibold" : "text-slate-400"
            }`}
          >
            {t(lang, "signIn")}
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("register");
              setErr(null);
            }}
            className={`flex-1 py-2 rounded-md text-xs font-medium transition cursor-pointer ${
              tab === "register" ? "bg-teal-500 text-slate-950 font-semibold" : "text-slate-400"
            }`}
          >
            {t(lang, "signUp")}
          </button>
        </div>

        {err && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {err}
          </div>
        )}

        <form onSubmit={submit} autoComplete="off" className="space-y-3.5">
          {tab === "register" && (
            <div>
              <label className="block text-xs text-slate-300 mb-1">Full name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Asha Devi"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-300 mb-1">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">Password</label>
            <div className="relative">
              <input
                type={showPw ? "text" : "password"}
                required
                minLength={8}
                autoComplete={tab === "login" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 pl-3 pr-9 py-2 text-sm text-slate-100"
              />
              <button
                type="button"
                aria-label={showPw ? "Hide password" : "Show password"}
                onClick={() => setShowPw((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {tab === "register" && (
            <div>
              <label className="block text-xs text-slate-300 mb-1">Phone (optional)</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+919876543210"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-semibold text-sm transition cursor-pointer"
          >
            {busy ? "Please wait..." : tab === "login" ? t(lang, "signIn") : t(lang, "signUp")}
          </button>
        </form>

        {tab === "login" && (
          <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
            <span className="text-xs text-slate-400">Quick fill:</span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setErr(null);
                  setEmail("admin@reliefmesh.local");
                  setPassword("AdminPass123!");
                }}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                {t(lang, "roleAdmin")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setErr(null);
                  setEmail("user@reliefmesh.local");
                  setPassword("DemoPass123!");
                }}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                {t(lang, "roleUser")}
              </button>
            </div>
          </div>
        )}

        <div className="text-center text-xs text-rose-300 pt-1">
          {t(lang, "footer112")}
        </div>
      </div>
    </div>
  );
}
