import { Suspense } from "react";
import type { Metadata } from "next";
import Messenger from "./Messenger";

export const metadata: Metadata = { title: "Мессенджер · ПАНДА" };

export default function MessengerPage() {
  return <Suspense fallback={null}><Messenger /></Suspense>;
}
