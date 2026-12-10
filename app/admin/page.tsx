import PageHeader from "../ui/PageHeader";
import SalesHistoryImport from "./SalesHistoryImport";
// Admin layout already verifies a logged-in administrator.
export const dynamic = "force-dynamic";

export default function AdminPage() {
  return (
    <section aria-label="Администрирование">
      <PageHeader variant="admin" title="Администрирование" description="Управление сотрудниками, доступами и настройками WorkSpace" />
      <SalesHistoryImport />
    </section>
  );
}
