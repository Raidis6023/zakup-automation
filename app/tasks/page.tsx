import PageHeader from "../ui/PageHeader";
import TasksBoard from "./TasksBoard";

export default function TasksPage() {
  return (
    <main className="page tasks-page">
      <PageHeader
        title="Задачи"
        description="Поручения, сроки и загрузка команды. Время указано по Красноярску."
      />
      <TasksBoard />
    </main>
  );
}
