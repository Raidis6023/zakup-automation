import type { ComponentProps } from "react";
import styles from "./CloseButton.module.css";

export default function CloseButton({className = "", "aria-label": label = "Закрыть", ...props}: ComponentProps<"button">) {
  return <button {...props} type="button" className={`home-icon-button ${styles.close} ${className}`} aria-label={label}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18"/>
    </svg>
  </button>;
}
