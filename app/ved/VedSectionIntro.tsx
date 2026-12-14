import type { ReactNode } from "react";
import PageHeader from "../ui/PageHeader";
import "./ved-sections.css";

export default function VedSectionIntro({
  title,
  description,
  className = "",
  actions,
  children,
}: {
  title: string;
  description: string;
  className?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className={`page ved-reference-page ved-module-page ${className}`}>
      <div className="container">
        <PageHeader
          variant="ved"
          title={title}
          description={description}
          showThemeToggle={false}
        />
        {actions && <div className="ved-module-toolbar">{actions}</div>}
        <section className="ved-module-content">
          {children}
        </section>
      </div>
    </main>
  );
}
