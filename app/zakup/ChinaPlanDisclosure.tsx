"use client";

import type { ReactNode } from "react";
import Button from "../ui/Button";
import { useWorkspaceDisclosure } from "../ui/useWorkspaceDisclosure";

/** Use the workspace's actual secondary button for these optional details. */
export default function ChinaPlanDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const { expanded, contentId, toggle } = useWorkspaceDisclosure();
  return <div className="china-plan-disclosure">
    <Button variant="secondary" className="china-plan-disclosure-trigger" aria-expanded={expanded}
      aria-controls={contentId} onClick={toggle}>
      <span className="china-plan-disclosure-chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
      {label}
    </Button>
    <div className="china-plan-disclosure-body" id={contentId} hidden={!expanded}>
      {children}
    </div>
  </div>;
}
