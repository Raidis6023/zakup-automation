export type TaskUrgency = "current" | "urgent" | "critical";
export type TaskDotColor = "gray" | "yellow" | "orange" | "red";
export type TaskStatus = "not_started" | "in_progress" | "completed";
export type TaskAction = "take" | "finish" | "cancel" | "open";

export type TaskItem = {
  id: string;
  title: string;
  creator: string;
  assignee: string;
  dotColor: TaskDotColor;
  action: TaskAction;
  status?: TaskStatus;
  isAdminTask?: boolean;
};

export type PersonalNote = {
  id: string;
  title: string;
  urgency: TaskUrgency;
  remind_at: string | null;
  status: TaskStatus;
  created_at: string;
};

export type WorkspaceTaskRecord = {
  id: string;
  title: string;
  urgency: TaskUrgency;
  created_by: string;
  created_department: string;
  target_department: string;
  assignee_id: string | null;
  taken_by: string | null;
  status: TaskStatus;
  phase?: "paused" | "review" | null;
  created_at: string;
  creator_name: string;
  assignee_name: string | null;
};

export type WorkspaceTaskSnapshot = {
  user_id: string;
  department: string;
  mode?: "work" | "admin";
  is_admin?: boolean;
  tasks: WorkspaceTaskRecord[];
  admin_tasks?: WorkspaceTaskRecord[];
  notes: PersonalNote[];
};

export function getUrgencyDotColor(urgency: TaskUrgency): TaskDotColor {
  if (urgency === "critical") return "red";
  if (urgency === "urgent") return "orange";
  return "yellow";
}

// Open the card for review or acceptance. Only a task the author personally
// took can use the one-click finish operation, including in the shared inbox.
function progressAction(task: WorkspaceTaskRecord, userId: string): TaskAction {
  return task.created_by === userId && task.taken_by === userId && !task.phase ? "finish" : "open";
}

function toTaskItem(
  task: WorkspaceTaskRecord,
  accepted: boolean,
  action: TaskAction
): TaskItem {
  return {
    id: task.id,
    title: task.title,
    creator: task.creator_name || "Сотрудник",
    assignee: task.target_department === "admin"
      ? "Администраторы"
      : task.assignee_name || (accepted ? "Исполнитель" : "Ожидает исполнителя"),
    dotColor: accepted ? getUrgencyDotColor(task.urgency) : "gray",
    action,
    status: task.status,
    isAdminTask: task.target_department === "admin",
  };
}

/** Author-based outbox: department changes must not hide previously assigned tasks. */
export function isTaskIssuedToAnotherDepartment(
  task: Pick<WorkspaceTaskRecord, "created_by" | "target_department">,
  userId: string,
  currentDepartment: string
): boolean {
  return task.created_by === userId &&
    task.target_department !== currentDepartment;
}

export function buildMyWorkspaceTasks(
  snapshot: WorkspaceTaskSnapshot | null
): TaskItem[] {
  if (!snapshot) return [];
  if (snapshot.mode === "admin") return buildAdminActiveWorkspaceTasks(snapshot);
  return snapshot.tasks
    .filter(task =>
      task.target_department !== "admin"
      && task.status === "in_progress"
      && (
        task.taken_by === snapshot.user_id
        || task.assignee_id === snapshot.user_id
      )
    )
    .map(task => toTaskItem(task, true, progressAction(task, snapshot.user_id)));
}

export function buildUnacceptedWorkspaceTasks(
  snapshot: WorkspaceTaskSnapshot | null
): TaskItem[] {
  if (!snapshot) return [];
  return snapshot.tasks
    .filter(task =>
      (
        task.target_department === snapshot.department
        || (
          snapshot.department.startsWith("category_manager:")
          && task.target_department === "category_manager"
        )
      )
      && task.status === "not_started"
      && (!task.assignee_id || task.assignee_id === snapshot.user_id)
      && task.taken_by === null
    )
    .map(task => toTaskItem(task, false, "take"));
}

export function buildCreatedByMeWorkspaceTasks(
  snapshot: WorkspaceTaskSnapshot | null
): TaskItem[] {
  if (!snapshot) return [];
  return snapshot.tasks
    .filter(task =>
      task.created_by === snapshot.user_id
      && task.created_department !== task.target_department
      && task.status !== "completed"
    )
    .map(task => toTaskItem(
      task,
      task.status === "in_progress"
      && (task.taken_by !== null || task.assignee_id !== null),
      "cancel"
    ));
}

export function buildPersonalNotes(
  snapshot: WorkspaceTaskSnapshot | null
): PersonalNote[] {
  return snapshot?.notes ?? [];
}


export function buildAdminUnacceptedWorkspaceTasks(snapshot: WorkspaceTaskSnapshot | null): TaskItem[] {
  if (!snapshot?.is_admin) return [];
  return (snapshot.admin_tasks ?? [])
    .filter(task => task.target_department === "admin" &&
      task.status === "not_started" && task.taken_by === null)
    .map(task => toTaskItem(task, false, "take"));
}
export function buildAdminActiveWorkspaceTasks(snapshot: WorkspaceTaskSnapshot | null): TaskItem[] {
  if (!snapshot?.is_admin) return [];
  return (snapshot.admin_tasks ?? [])
    .filter(task => task.target_department === "admin" && task.status === "in_progress")
    .map(task => toTaskItem(task, true, progressAction(task, snapshot.user_id)));
}


/** Shared administration inbox: taken and untaken tasks stay visible until finished. */
export function buildAdminWorkspaceTasks(
  snapshot: WorkspaceTaskSnapshot | null
): TaskItem[] {
  if (!snapshot?.is_admin) return [];
  return (snapshot.admin_tasks ?? [])
    .filter(task => task.target_department === "admin" &&
      (task.status === "not_started" || task.status === "in_progress"))
    .map(task => toTaskItem(
      task,
      task.status === "in_progress",
      task.status === "in_progress" ? progressAction(task, snapshot.user_id) : "take"
    ));
}
