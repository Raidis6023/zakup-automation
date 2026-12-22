
"use client";

import type { ReactNode } from "react";

import { usePathname } from "next/navigation";

import ConfirmProvider from "./ui/ConfirmAction";
import WorkspaceShell from "./WorkspaceShell";
import { workspaceTabTitle } from "./ui/workspace-breadcrumb-routes";
import UsageObserver from "./UsageObserver";
import WorkspaceFileDrop from "./ui/WorkspaceFileDrop";
import { labRoute } from "./sandbox/preview";

// ============================================================
// ТИПЫ
// ============================================================

type Props = {
  children: ReactNode;
};

// ============================================================
// СЛУЖЕБНЫЕ СТРАНИЦЫ БЕЗ ОБОЛОЧКИ WORKSPACE
// ============================================================

const standalonePaths = [
  "/login",
  "/signin",
  "/sign-in",
  "/register",
  "/auth",
  "/reset-password",
  "/set-password",
  "/forgot-password",
  "/access-denied",
];

function isStandalonePage(
  pathname: string
): boolean {
  return standalonePaths.some(
    (path) =>
      pathname === path ||
      pathname.startsWith(`${path}/`)
  );
}

// ============================================================
// ЕДИНЫЙ МАРШРУТИЗАТОР WORKSPACE
// ============================================================

export default function WorkspaceRouteFrame({
  children,
}: Props) {
  const pathname = usePathname() ?? "/";
  // The protected sandbox layout owns its shell. Do not mount live observers there.
  if (labRoute(pathname)) return <ConfirmProvider>{children}</ConfirmProvider>;

  // Страницы входа и восстановления доступа
  // не оборачиваются рабочим интерфейсом.

  if (isStandalonePage(pathname)) {
    return <><title>{workspaceTabTitle(pathname)}</title>{children}</>;
  }

  // Главная имеет собственный заголовок; другие страницы получают общий путь.

  return (
    <ConfirmProvider>
      <WorkspaceShell module={pathname !== "/"}>
        {children}
        <UsageObserver pathname={pathname} />
        <WorkspaceFileDrop key={pathname} />
      </WorkspaceShell>
    </ConfirmProvider>
  );
}
