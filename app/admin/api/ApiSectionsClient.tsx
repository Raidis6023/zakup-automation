"use client";

import { useState } from "react";
import ApiConnectionsClient from "./ApiConnectionsClient";
import OneCConnectionCard from "./OneCConnectionCard";

type Section = "own" | "external";

export default function ApiSectionsClient({ oneCConfigured }: { oneCConfigured: boolean }) {
  const [section, setSection] = useState<Section>("own");
  const [externalVisited, setExternalVisited] = useState(false);

  function selectSection(next: Section) {
    if (next === "external") setExternalVisited(true);
    setSection(next);
  }

  return (
    <div className="api-settings-root">
      <div className="api-settings-switch" role="group" aria-label="Тип подключения">
        <button type="button" aria-pressed={section === "own"} aria-controls="api-own-panel"
          onClick={() => selectSection("own")}>Наш API</button>
        <button type="button" aria-pressed={section === "external"} aria-controls="api-external-panel"
          onClick={() => selectSection("external")}>Сторонний API</button>
      </div>
      <section id="api-own-panel" className="api-settings-section" hidden={section !== "own"} aria-label="Наш API">
        <OneCConnectionCard configured={oneCConfigured} />
      </section>
      <section id="api-external-panel" className="api-settings-section" hidden={section !== "external"} aria-label="Сторонний API">
        {/* Keep the form mounted after first use so switching sections does not
            erase unsaved inputs or interrupt an in-flight verification. */}
        {externalVisited && <ApiConnectionsClient />}
      </section>
    </div>
  );
}
