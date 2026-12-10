import type { Metadata } from "next";
import Messenger from "./Messenger";

export const metadata: Metadata = { title: "Мессенджер · ПАНДА" };

export default function MessengerPage() {
  return <Messenger />;
}
