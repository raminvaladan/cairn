// Close button on composer notices: a notice the person closed stays hidden for this session (sessionStorage).
// Hiding is only a display choice; it never revokes or changes anything else.
import { useCallback, useEffect, useState } from "react";

export function dismissKey(kind: string, id: string): string {
  return `cairn.dismissed.${kind}.${id}`;
}

export function isDismissed(key: string, store: Pick<Storage, "getItem"> = sessionStorage): boolean {
  try {
    return store.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function dismiss(key: string, store: Pick<Storage, "setItem"> = sessionStorage): void {
  try {
    store.setItem(key, "1");
  } catch {
    // Storage refused: the notice is hidden for this render only.
  }
}

/** The notice's hidden state for `key`, and a callback that hides it. */
export function useDismissed(key: string): [boolean, () => void] {
  const [hidden, setHidden] = useState(() => isDismissed(key));
  useEffect(() => {
    setHidden(isDismissed(key));
  }, [key]);
  const hide = useCallback(() => {
    dismiss(key);
    setHidden(true);
  }, [key]);
  return [hidden, hide];
}
