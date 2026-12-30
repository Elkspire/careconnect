"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** Text to add to the open note: below what's there, and the diagnosis only if there isn't one. */
export interface NoteAddition {
  notes: string;
  diagnosis: string;
}
type AddToNote = (addition: NoteAddition) => void;

interface NoteBridge {
  /** Whether a note editor is open to add to. */
  ready: boolean;
  /** For the note editor: how it takes text, or null when it goes. */
  register: (add: AddToNote | null) => void;
  /** Adds to the open note, which saves it as if typed, and shows it. False if none is open. */
  addToNote: (addition: NoteAddition) => boolean;
}

const Context = createContext<NoteBridge | null>(null);

/** Null outside a provider: there's no other panel to take text from. */
export const useNoteBridge = () => useContext(Context);

/**
 * Lets one panel beside the call (the drafted note) add to the note editor
 * in another, through the editor's own saving, so a half-typed note isn't
 * overwritten or caught out by a save from somewhere else.
 */
export function NoteBridgeProvider({ onAdded, children }: { onAdded: () => void; children: ReactNode }) {
  const add = useRef<AddToNote | null>(null);
  const added = useRef(onAdded);
  useEffect(() => {
    added.current = onAdded;
  }, [onAdded]);
  const [ready, setReady] = useState(false);

  const register = useCallback((fn: AddToNote | null) => {
    add.current = fn;
    setReady(!!fn);
  }, []);
  const addToNote = useCallback((addition: NoteAddition) => {
    if (!add.current) return false;
    add.current(addition);
    added.current();
    return true;
  }, []);

  const value = useMemo(() => ({ ready, register, addToNote }), [ready, register, addToNote]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
