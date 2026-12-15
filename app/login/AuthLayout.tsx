import type { ReactNode } from "react";
import HomeThemeToggle from "../HomeThemeToggle";
import WorkspaceCompanyLogo from "../WorkspaceCompanyLogo";
import "./login.css";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth-page">
      <header className="auth-topbar">
        <div role="img" aria-label="ПАНДА">
          <WorkspaceCompanyLogo />
        </div>
        <HomeThemeToggle />
      </header>
      <div className="auth-content">{children}</div>
    </main>
  );
}
