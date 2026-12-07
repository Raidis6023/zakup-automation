import PageHeader from "../../ui/PageHeader";
import SchedulerClient from "./SchedulerClient";
import "./scheduler.css";
export const dynamic="force-dynamic";
export default function SchedulerPage(){
  return <main className="scheduler-page workspace-ui"><PageHeader variant="admin" title="Планировщик v8"/><SchedulerClient/></main>;
}
