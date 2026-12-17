import PageHeader from "../../ui/PageHeader";
import TasksBoard from "../../tasks/TasksBoard";

export default function AdminTasksPage() {
  return (
    <main className="page tasks-page">
      <PageHeader
        variant="admin"
        title="Задачи"
        description="Поручения, сроки и загрузка команды. Время указано по Красноярску."
      />
      <TasksBoard />
    </main>
  );
}
