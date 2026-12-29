export type ThemeId =
  | "indigo"
  | "gold"
  | "lichess"
  | "midnight"
  | "emerald"
  | "nordic"
  | "rosewood"
  | "tourney-blue"
  | "sepia";

export type LayoutId = "sidebar" | "topbar" | "compact" | "ultrawide";

export interface ThemePreset {
  id: ThemeId;
  name: string;
  subtitle: string;
  mode: "dark" | "light";
  bg: string;
  card: string;
  accent: string;
  boardLight: string;
  boardDark: string;
}

export interface LayoutPreset {
  id: LayoutId;
  name: string;
  description: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "indigo",
    name: "Coach Indigo",
    subtitle: "Dark · Clean Coaching",
    mode: "dark",
    bg: "#090b12",
    card: "#111524",
    accent: "#6366f1",
    boardLight: "#e8ebf2",
    boardDark: "#636c8c",
  },
  {
    id: "gold",
    name: "Tournament Gold",
    subtitle: "Dark · Warm Walnut",
    mode: "dark",
    bg: "#0b0f16",
    card: "#121823",
    accent: "#e5b869",
    boardLight: "#e9d9bd",
    boardDark: "#9b734e",
  },
  {
    id: "lichess",
    name: "Lichess Classic",
    subtitle: "Light · Walnut",
    mode: "light",
    bg: "#f4f1ea",
    card: "#ffffff",
    accent: "#15803d",
    boardLight: "#f0d9b5",
    boardDark: "#b58863",
  },
  {
    id: "midnight",
    name: "Midnight Slate",
    subtitle: "Dark · Ice Blue",
    mode: "dark",
    bg: "#0a0e1a",
    card: "#111827",
    accent: "#38bdf8",
    boardLight: "#dee7ef",
    boardDark: "#4b6b88",
  },
  {
    id: "emerald",
    name: "Emerald Club",
    subtitle: "Dark · USCF Green",
    mode: "dark",
    bg: "#07130e",
    card: "#0f1f18",
    accent: "#34d399",
    boardLight: "#edeed1",
    boardDark: "#4e7a57",
  },
  {
    id: "nordic",
    name: "Nordic Ivory",
    subtitle: "Light · Steel Blue",
    mode: "light",
    bg: "#eef2f6",
    card: "#ffffff",
    accent: "#2563eb",
    boardLight: "#e8edf2",
    boardDark: "#6c869e",
  },
  {
    id: "rosewood",
    name: "Rosewood Grand",
    subtitle: "Dark · Mahogany",
    mode: "dark",
    bg: "#120d10",
    card: "#1c1419",
    accent: "#e2a07a",
    boardLight: "#f0decb",
    boardDark: "#7c3f38",
  },
  {
    id: "tourney-blue",
    name: "Tournament Blue",
    subtitle: "Dark · Competition Navy",
    mode: "dark",
    bg: "#0c111a",
    card: "#131b29",
    accent: "#60a5fa",
    boardLight: "#e6ebf2",
    boardDark: "#5c7ca0",
  },
  {
    id: "sepia",
    name: "Sepia Manuscript",
    subtitle: "Light · Chess Book",
    mode: "light",
    bg: "#f5efe2",
    card: "#fbf8f1",
    accent: "#9f2d20",
    boardLight: "#f2e5cf",
    boardDark: "#a37b56",
  },
];

export const LAYOUT_PRESETS: LayoutPreset[] = [
  {
    id: "sidebar",
    name: "Slim Sidebar",
    description: "260px left rail + wider workspace",
  },
  {
    id: "topbar",
    name: "Top Straight Nav",
    description: "Horizontal top bar + full-width stage",
  },
  {
    id: "compact",
    name: "Compact Rail",
    description: "205px slim nav + top repertoire bar",
  },
  {
    id: "ultrawide",
    name: "Ultra-Wide Pro",
    description: "1460px stage + 78px icon rail",
  },
];
