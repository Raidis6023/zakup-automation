"use client";

import { useId, useState, type KeyboardEvent } from "react";

/**
 * The single disclosure contract for workspace panels and product sections.
 * Closed by default. Sales tables explicitly opt into an open first view.
 */
export function useWorkspaceDisclosure(initiallyExpanded = false) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const id = useId();
  const contentId = `workspace-disclosure-${id.replaceAll(":", "")}`;

  function toggle() {
    setExpanded(previous => !previous);
  }

  function onHeaderKeyDown(event: KeyboardEvent<HTMLElement>) {
    // Buttons and links inside a clickable panel header keep their own keys.
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  }

  return { expanded, contentId, toggle, onHeaderKeyDown };
}
