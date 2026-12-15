"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import CloseButton from "./CloseButton";
import styles from "./ProductDetailsDialog.module.css";

export default function ProductDetailsDialog({ title, subtitle, metadata, variant, onClose, children }: {
  title: string;
  subtitle?: string;
  metadata?: ReactNode;
  variant?: "sales";
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return <dialog ref={ref} className={`${styles.dialog}${variant === "sales" ? " " + styles.sales : ""} workspace-scrollport`}
    aria-labelledby={titleId} data-product-details-dialog onClose={onClose}
    onClick={event => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    }}>
    <article>
      <header className={styles.header}>
        <div><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}{metadata}</div>
        <CloseButton onClick={() => ref.current?.close()}/>
      </header>
      <div className={styles.body}>{children}</div>
    </article>
  </dialog>;
}
