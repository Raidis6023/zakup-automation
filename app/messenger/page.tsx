import { Suspense } from "react";
import Messenger from "./Messenger";

export default function MessengerPage() {
  return <Suspense fallback={null}><Messenger /></Suspense>;
}
