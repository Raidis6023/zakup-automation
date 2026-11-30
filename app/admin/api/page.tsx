import PageHeader from "../../ui/PageHeader";
import ApiSectionsClient from "./ApiSectionsClient";
import "./api-settings.css";

export const dynamic = "force-dynamic";

export default function AdminApiPage() {
  // Pass only a boolean to the browser, never the configured hash or key.
  const oneCConfigured = /^[a-f0-9]{64}$/i.test(process.env.ONE_C_API_KEY_SHA256?.trim() ?? "");
  return (
    <main className="api-settings-page workspace-ui">
      <PageHeader
        variant="admin"
        title="API"
        description="Интеграции ПАНДЫ и подключения внешних сервисов."
      />
      <ApiSectionsClient oneCConfigured={oneCConfigured} />
    </main>
  );
}
