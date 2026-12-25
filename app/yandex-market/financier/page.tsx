import PageHeader from "../../ui/PageHeader";
import FinanceWorkspace from "../../components/finance/FinanceWorkspace";
import YandexFinancierClient from './YandexFinancierClient';
import '../../ozon/financier/financier.css';
import './finance.css';
import '../../ozon/financier/campaigns.css';
import "../../components/finance/finance-workspace.css";
export const dynamic='force-dynamic';
export default function Page(){
 return <main className="ozf-page ymf ozf-workspace-finance market-report"><PageHeader variant="financier" title="Финансы · Яндекс Маркета" description="Финансовая аналитика, доходы и расходы по артикулам Яндекс Маркета." />
  <FinanceWorkspace market="yandex"><YandexFinancierClient /></FinanceWorkspace>
 </main>;
}
