"use client";

import { markTaskClient } from "@/lib/usage/client";

import {
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  usePathname,

} from "next/navigation";

import {
  createClient,
} from "../lib/supabase/client";

import {
  HomeBellIcon,
  HomeTasksIcon,
} from "./HomeHeaderIcons";

import {
  buildCreatedByMeWorkspaceTasks,
  buildAdminActiveWorkspaceTasks,
  buildAdminUnacceptedWorkspaceTasks,
  buildAdminWorkspaceTasks,
  buildMyWorkspaceTasks,
  buildPersonalNotes,
  buildUnacceptedWorkspaceTasks,
  type PersonalNote,
  type TaskItem,
} from "./HomeTasksData";



import "./HomeRightPanel.css";
import type useWorkspaceTasks from "./useWorkspaceTasks";

type TabId = "my" | "unaccepted" | "created" | "notes" | "admin" | "active";

const TASK_TABS: Array<{ id: TabId; label: string }> = [
  { id: "my", label: "Мои" },
  { id: "unaccepted", label: "Непринятые" },
  { id: "created", label: "Поставленные мной" },
  { id: "notes", label: "Заметки" },
  { id: "admin", label: "Админ" },
];
const ADMIN_TASK_TABS: Array<{ id: TabId; label: string }> = [
  { id: "active", label: "Активные" },
  { id: "unaccepted", label: "Непринятые" },
  { id: "notes", label: "Заметки" },
];

function ToggleIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}


type Tab="tasks"|"notifications"|null;
export default function HomeRightPanel({tab,change,children,feed}:{feed:ReturnType<typeof useWorkspaceTasks>;tab:Tab;change:React.Dispatch<React.SetStateAction<Tab>>;children:React.ReactNode}) {
  const pathname = usePathname() ?? "/";
  const adminHomeMode = pathname.startsWith("/admin");
  const open=tab!==null;

  const {
    snapshot: workspaceTaskSnapshot,
    loading: workspaceTasksLoading,
    error: workspaceTasksError,
  } = feed;


  const [panelPath, setPanelPath] = useState(pathname);
  const [activeTab, setActiveTab] =
    useState<TabId>(adminHomeMode ? "active" : "my");

  const taskListHref = adminHomeMode || activeTab === "admin" ? "/admin/tasks" : "/tasks";
  const taskHref = (id: string) => taskListHref + "?task=" + encodeURIComponent(id);

  const [busyTaskIds, setBusyTaskIds] =
    useState<Set<string>>(() => new Set());

  const [taskActionError, setTaskActionError] =
    useState<string | null>(null);

  // Reset the task context before rendering controls for a different route.
  if (panelPath !== pathname) {
    setPanelPath(pathname);

    setActiveTab(adminHomeMode ? "active" : "my");
  }

  useEffect(()=>{change(null)},[pathname,change]);
  useEffect(()=>{
    function toggle(){change(current=>current?null:"tasks")}
    function escape(e:KeyboardEvent){if(e.key==="Escape")change(null)}
    window.addEventListener("workspace-toggle-right-panel",toggle);
    window.addEventListener("keydown",escape);
    return ()=>{
      window.removeEventListener("workspace-toggle-right-panel",toggle);
      window.removeEventListener("keydown",escape);
    };
  },[change]);
  async function handleTaskAction(task: TaskItem) {
    if (!task.action || busyTaskIds.has(task.id)) return;
    if (task.action === "open") {
      window.location.assign(taskHref(task.id));
      return;
    }

    setBusyTaskIds(current => new Set(current).add(task.id));
    setTaskActionError(null);

    try {
      const actionMode = adminHomeMode || activeTab === "admin" ? "admin" : "work";
      const request = createClient().rpc("workspace_task_action_v2", {
        p_mode: actionMode,
        p_action: task.action,
        p_payload: { id: task.id },
      });
      const completed=markTaskClient(request, task.action);
      const { error } = await request;

      if (error) throw error;
      completed?.();

      if (task.action === "take") {
        setActiveTab(actionMode === "admin"
          ? (adminHomeMode ? "active" : "admin")
          : "my");
      }

      window.dispatchEvent(new CustomEvent("workspace-tasks-updated"));
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : "Не удалось изменить задачу";

      setTaskActionError(
        message.toLowerCase().includes("уже взята")
          ? "Эту задачу уже взял другой сотрудник. Список обновлён."
          : message
      );

      // Refresh even on a conflict: another employee may have won the race.
      window.dispatchEvent(new CustomEvent("workspace-tasks-updated"));
    } finally {
      setBusyTaskIds(current => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
    }
  }

  const tabs = adminHomeMode
    ? ADMIN_TASK_TABS
    : TASK_TABS.filter(tab => tab.id !== "admin" || workspaceTaskSnapshot?.is_admin);
  const myTasks = useMemo<TaskItem[]>(
    () => buildMyWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const unacceptedTasks = useMemo<TaskItem[]>(
    () => buildUnacceptedWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const createdTasks = useMemo<TaskItem[]>(
    () => buildCreatedByMeWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const personalNotes = useMemo<PersonalNote[]>(
    () => buildPersonalNotes(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const adminActiveTasks = useMemo<TaskItem[]>(
    () => buildAdminActiveWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const adminUnacceptedTasks = useMemo<TaskItem[]>(
    () => buildAdminUnacceptedWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const adminAllTasks = useMemo<TaskItem[]>(
    () => buildAdminWorkspaceTasks(workspaceTaskSnapshot),
    [workspaceTaskSnapshot]
  );
  const adminTasksCount = adminAllTasks.length;

  const filteredTasks = adminHomeMode
    ? (activeTab === "active" ? adminActiveTasks : adminUnacceptedTasks)
    : activeTab === "admin"
      ? adminAllTasks
      : activeTab === "my"
        ? myTasks
        : activeTab === "unaccepted"
          ? unacceptedTasks
          : createdTasks;

  const emptyMessage = adminHomeMode
    ? (activeTab === "active"
        ? "Активных задач отдела администрирования пока нет."
        : "Непринятых задач отдела администрирования пока нет.")
    : activeTab === "admin"
      ? "Активных и непринятых задач администрирования нет."
      : activeTab === "my"
        ? "Задач, взятых вами в работу, пока нет."
        : activeTab === "unaccepted"
          ? "Непринятых задач для вашего отдела нет."
          : "Вы пока не поставили задач другим отделам.";

  return (
    <aside
      id="workspace-right-panel"
      className={
        [
          "home-right-panel",
          adminHomeMode
            ? "home-right-panel--admin"
            : "home-right-panel--work",
          open
            ? ""
            : "home-right-panel--collapsed",
        ]
          .filter(Boolean)
          .join(" ")
      }
      aria-label="Правая рабочая панель"
    >
      {(pathname==="/"||pathname==="/admin")&&<button
        type="button"
        className="home-right-panel-toggle"
        onClick={
          () => {
            window.dispatchEvent(
              new CustomEvent(
                "workspace-toggle-right-panel"
              )
            );
          }
        }
        aria-label={
          open
            ? "Свернуть правую панель"
            : "Развернуть правую панель"
        }
      >
        <ToggleIcon />
      </button>}
      {open&&<>
       <div className="notice-tabs">
        <button aria-pressed={tab==="tasks"} onClick={()=>change("tasks")}><HomeTasksIcon/>Задачи</button>
        <button aria-pressed={tab==="notifications"} onClick={()=>change("notifications")}><HomeBellIcon/>Уведомления</button>
        <button aria-label="Закрыть панель" onClick={()=>change(null)}>×</button>
       </div>
       <div className="home-right-panel-content">
       {tab==="tasks"?(
      <section
        className="
          home-right-panel-section
          home-right-panel-tasks
        "
      >
        <div className="home-right-panel-heading">
          <span className="home-right-panel-heading-icon">
            <HomeTasksIcon />
          </span>
          <strong>Центр задач</strong>
          <a className="home-right-panel-all-tasks" href={taskListHref}>
            Все задачи
          </a>
        </div>

        <div className="home-right-panel-tabs">
          {
            tabs.map(
              tab => (
                <button
                  key={tab.id}
                  aria-pressed={activeTab === tab.id}
                  type="button"
                  className={
                    activeTab === tab.id
                      ? "home-right-panel-tab home-right-panel-tab--active"
                      : "home-right-panel-tab"
                  }
                  onClick={
                    () => setActiveTab(tab.id)
                  }
                >
                  {tab.label}
                  {tab.id === "admin" && adminTasksCount > 0 && (
                    <span className="home-right-panel-admin-count" aria-label={`Всего незавершённых задач: ${adminTasksCount}`}>
                      <span className="home-right-panel-admin-count-number">{adminTasksCount}</span>
                    </span>
                  )}
                </button>
              )
            )
          }
        </div>

        {taskActionError && (
          <div className="home-right-panel-task-error" role="alert">
            {taskActionError}
          </div>
        )}

        <div className="home-right-panel-task-list">
          {
            workspaceTasksLoading && !workspaceTaskSnapshot
              ? (
                <div className="home-right-panel-empty">
                  Загружаем задачи…
                </div>
              )
              : workspaceTasksError && !workspaceTaskSnapshot
                ? (
                  <div className="home-right-panel-empty">
                    Не удалось загрузить задачи.
                  </div>
                )
                : activeTab === "notes"
                  ? personalNotes.length > 0
                    ? personalNotes.map(note => (
                        <div
                          key={note.id}
                          className="
                            home-right-panel-task
                            home-right-panel-task--note
                          "
                        >
                          <div>
                            <strong>{note.title}</strong>
                            <span>Личная заметка</span>
                          </div>
                        </div>
                      ))
                    : (
                      <div className="home-right-panel-empty">
                        Заметок пока нет.
                      </div>
                    )
                  : filteredTasks.length > 0
                    ? filteredTasks.map(task => (
                        <div
                          key={task.id}
                          className="home-right-panel-task"
                        >
                          <span
                            className={
                              `home-right-panel-status home-right-panel-status--${task.dotColor}`
                            }
                          />
                          <div className="home-right-panel-task-copy">
                            <strong>
                              <a href={taskHref(task.id)} title={task.title}>{task.title}</a>
                            </strong>
                            <span>
                              {task.creator}
                              {" → "}
                              {task.assignee}
                            </span>
                          </div>
                          <button
                            type="button"
                            className={
                              `home-right-panel-task-action home-right-panel-task-action--${task.action}`
                            }
                            disabled={busyTaskIds.has(task.id)}
                            onClick={() => void handleTaskAction(task)}
                          >
                            {
                              busyTaskIds.has(task.id)
                                ? "..."
                                : task.action === "take"
                                  ? "Взять в работу"
                                  : task.action === "open" ? "Открыть" : task.action === "finish"
                                    ? "Завершить"
                                    : "Отменить"
                            }
                          </button>
                        </div>
                      ))
                    : (
                      <div className="home-right-panel-empty">
                        {emptyMessage}
                      </div>
                    )
          }
        </div>
      </section>

       ):children}
       </div>
      </>}
    </aside>
  );
}
