"use client";

import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Button from "./Button";
import CloseButton from "./CloseButton";
import styles from "./ConfirmAction.module.css";

type Question = { action: string; message: string };
type Ask = (action: string, message: string) => Promise<boolean>;

const ConfirmContext = createContext<Ask>(async () => false);
export function useConfirmAction() {
  return useContext(ConfirmContext);
}

export default function ConfirmProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [question, setQuestion] = useState<Question | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<((answer: boolean) => void) | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  const ask = useCallback<Ask>((action, message) => {
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      pending.current = resolve;
      setQuestion({ action, message });
    });
  }, []);

  const finish = useCallback((answer: boolean) => {
    const resolve = pending.current;
    if (!resolve) return;
    pending.current = null;
    dialog.current?.close();
    setQuestion(null);
    resolve(answer);
  }, []);

  // Never carry a destructive confirmation over to another screen.
  useLayoutEffect(() => () => finish(false), [pathname, finish]);
  useLayoutEffect(() => {
    if (question && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
    }
  }, [question]);

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {question && (
        <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
          onCancel={event => { event.preventDefault(); finish(false); }}
          onClick={event => { if (event.target === event.currentTarget) finish(false); }}>
          <div className={styles.body}>
            <header>
              <h2 id={titleId}>{question.action}?</h2>
              <CloseButton onClick={() => finish(false)} />
            </header>
            <p id={descriptionId}>{question.message}</p>
            <footer>
              <Button variant="secondary" data-cancel="" onClick={() => finish(false)}>Отмена</Button>
              <Button onClick={() => finish(true)}>{question.action}</Button>
            </footer>
          </div>
        </dialog>
      )}
    </ConfirmContext.Provider>
  );
}
