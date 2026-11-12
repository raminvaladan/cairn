import type { ThemeChoice } from "@cairn/protocol";
import { useCallback, useEffect, useState } from "react";
import { bridge } from "./presence";

export const THEME_OPTIONS: readonly { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/**
 * The interface theme the person chose, and a way to change it. One mechanism for every window (settings, gallery):
 * main holds the choice, applies it to every window at once, stores it through the core, and tells every window.
 */
export function useThemeChoice(): { choice: ThemeChoice | undefined; saved: boolean; setChoice: (choice: ThemeChoice) => Promise<void> } {
  const [choice, setChoiceState] = useState<ThemeChoice | undefined>(undefined);
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    const api = bridge();
    if (!api) return;
    let live = true;
    void api.getTheme().then((s) => {
      if (live) {
        setChoiceState(s.choice);
        setSaved(s.saved);
      }
    });
    const stop = api.onTheme((s) => {
      setChoiceState(s.choice);
      setSaved(s.saved);
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  const setChoice = useCallback(async (next: ThemeChoice) => {
    const api = bridge();
    if (!api) return;
    setChoiceState(next);
    const s = await api.setTheme(next);
    setChoiceState(s.choice);
    setSaved(s.saved);
  }, []);
  return { choice, saved, setChoice };
}
