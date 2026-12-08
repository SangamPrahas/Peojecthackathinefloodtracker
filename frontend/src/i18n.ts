import type { Lang } from "./types";

const dict = {
  en: {
    appName: "ReliefMesh",
    roleAdmin: "Admin",
    roleUser: "User",
    footer112: "In immediate danger, call 112.",
    demoBanner: "DEMO DATA — NOT REAL EMERGENCIES",
    signIn: "Sign In",
    signUp: "Sign Up",
    signOut: "Sign Out",
    askBtn: "Ask",
    askTitle: "Ask Assistant",
    askPlaceholder: "Ask a question...",
    basicMode: "Basic mode",
    liveLabel: "Live",
    refreshedLabel: "Refreshed",
    offlineLabel: "Offline",
    // User 4 tabs
    tabHelp: "Help",
    tabMyRequests: "My Requests",
    tabSupplies: "Supplies",
    tabTasks: "Tasks",
    // Admin 6 tabs
    tabOverview: "Overview",
    tabRequests: "Requests",
    tabMap: "Map",
    tabDeliveries: "Deliveries",
    tabSettings: "Settings",
    // Actions
    submitRequest: "Request Help",
    useMyLocation: "Use my location",
    runAnalysis: "Run analysis",
    approve: "Approve",
    reject: "Reject",
    assignDelivery: "Assign delivery",
  },
  hi: {
    appName: "रिलीफमेश",
    roleAdmin: "एडमिन",
    roleUser: "यूज़र",
    footer112: "तत्काल खतरे में 112 पर कॉल करें।",
    demoBanner: "डेमो डेटा — यह वास्तविक आपात स्थिति नहीं है",
    signIn: "साइन इन",
    signUp: "साइन अप",
    signOut: "साइन आउट",
    askBtn: "पूछें",
    askTitle: "सहायक",
    askPlaceholder: "अपना प्रश्न लिखें...",
    basicMode: "बेसिक मोड",
    liveLabel: "लाइव",
    refreshedLabel: "रिफ्रेश्ड",
    offlineLabel: "ऑफलाइन",
    tabHelp: "मदद",
    tabMyRequests: "मेरे अनुरोध",
    tabSupplies: "आपूर्ति",
    tabTasks: "कार्य",
    tabOverview: "सारांश",
    tabRequests: "अनुरोध",
    tabMap: "मानचित्र",
    tabDeliveries: "डिलीवरी",
    tabSettings: "सेटिंग्स",
    submitRequest: "मदद मांगें",
    useMyLocation: "मेरा स्थान उपयोग करें",
    runAnalysis: "विश्लेषण चलाएँ",
    approve: "स्वीकृत करें",
    reject: "अस्वीकार करें",
    assignDelivery: "डिलीवरी सौंपें",
  },
  te: {
    appName: "రిలీఫ్‌మెష్",
    roleAdmin: "అడ్మిన్",
    roleUser: "యూజర్",
    footer112: "తక్షణ ప్రమాదంలో 112కు కాల్ చేయండి.",
    demoBanner: "డెమో డేటా — ఇవి నిజమైన అత్యవసరాలు కావు",
    signIn: "సైన్ ఇన్",
    signUp: "సైన్ అప్",
    signOut: "సైన్ అవుట్",
    askBtn: "అడగండి",
    askTitle: "సహాయకుడు",
    askPlaceholder: "ప్రశ్న అడగండి...",
    basicMode: "బేసిక్ మోడ్",
    liveLabel: "లైవ్",
    refreshedLabel: "రిఫ్రెష్",
    offlineLabel: "ఆఫ్‌లైన్",
    tabHelp: "సహాయం",
    tabMyRequests: "నా అభ్యర్థనలు",
    tabSupplies: "సరఫరాలు",
    tabTasks: "పనులు",
    tabOverview: "అవలోకనం",
    tabRequests: "అభ్యర్థనలు",
    tabMap: "మ్యాప్",
    tabDeliveries: "డెలివరీలు",
    tabSettings: "సెట్టింగులు",
    submitRequest: "సహాయం కోరండి",
    useMyLocation: "నా లొకేషన్ వాడండి",
    runAnalysis: "విశ్లేషణ నడపండి",
    approve: "ఆమోదించండి",
    reject: "తిరస్కరించండి",
    assignDelivery: "డెలివరీ కేటాయించండి",
  },
} as const;

export type I18nKey = keyof (typeof dict)["en"];

export function t(lang: Lang, key: I18nKey): string {
  return dict[lang]?.[key] ?? dict.en[key];
}

export function formatAge(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return "unknown";
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  const sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}
