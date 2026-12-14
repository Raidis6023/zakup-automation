import PageHeader from "../ui/PageHeader";
import ThemeSettings from "./ThemeSettings";
import SettingsNavigation from "./SettingsNavigation";

export default function SettingsPage() {
  return (
    <main className="page">
      <PageHeader title="Темы оформления" />
      <SettingsNavigation current="theme" />
      <ThemeSettings />
    </main>
  );
}
