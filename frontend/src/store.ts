import { create } from "zustand";
import type { AppMode, Lang, UserMe } from "./types";

export type ThemeMode = "dark" | "light";
export type WsState = "live" | "refreshed" | "offline";

export interface ToastItem {
  id: number;
  msg: string;
  kind: "ok" | "err";
}

interface AppStore {
  user: UserMe | null;
  booting: boolean;
  theme: ThemeMode;
  lang: Lang;
  mode: AppMode;
  wsState: WsState;
  chatOpen: boolean;
  refreshSignal: number;
  toasts: ToastItem[];

  setUser: (u: UserMe | null) => void;
  setBooting: (b: boolean) => void;
  toggleTheme: () => void;
  setLang: (l: Lang) => void;
  setMode: (m: AppMode) => void;
  setWsState: (w: WsState) => void;
  bumpRefresh: () => void;
  setChatOpen: (open: boolean) => void;
  addToast: (msg: string, kind?: "ok" | "err") => void;
}

const savedTheme = ((): ThemeMode => {
  try {
    return localStorage.getItem("rm_theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
})();

if (typeof document !== "undefined") {
  document.documentElement.classList.toggle("dark", savedTheme === "dark");
  document.documentElement.classList.toggle("light", savedTheme === "light");
}

const savedLang = ((): Lang => {
  try {
    const v = localStorage.getItem("rm_lang");
    return v === "hi" || v === "te" ? v : "en";
  } catch {
    return "en";
  }
})();

let toastSeq = 1;

export const useAppStore = create<AppStore>((set) => ({
  user: null,
  booting: true,
  theme: savedTheme,
  lang: savedLang,
  mode: "live",
  wsState: "offline",
  chatOpen: false,
  refreshSignal: 0,
  toasts: [],

  setUser: (user) => set((s) => ({ user, lang: user?.lang ?? s.lang })),
  setBooting: (booting) => set({ booting }),
  toggleTheme: () =>
    set((s) => {
      const next: ThemeMode = s.theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("rm_theme", next);
      } catch {
        // ignore
      }
      if (typeof document !== "undefined") {
        document.documentElement.classList.toggle("dark", next === "dark");
        document.documentElement.classList.toggle("light", next === "light");
      }
      return { theme: next };
    }),
  setLang: (lang) => {
    try {
      localStorage.setItem("rm_lang", lang);
    } catch {
      // ignore
    }
    set({ lang });
  },
  setMode: (mode) => set({ mode }),
  setWsState: (wsState) => set({ wsState }),
  bumpRefresh: () => set((s) => ({ refreshSignal: s.refreshSignal + 1 })),
  setChatOpen: (chatOpen) => set({ chatOpen }),
  addToast: (msg, kind = "ok") => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { id, msg, kind }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
    }, 4000);
  },
}));
