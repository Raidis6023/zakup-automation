"use client";

import { useWorkspaceDisclosure } from "../ui/useWorkspaceDisclosure";

import ButtonLink from "../ui/ButtonLink";
import TableGridIcon from "../ui/TableGridIcon";

import {
  useEffect,
  useState,
  type ReactNode,
} from "react";




// ============================================================
// ИКОНКА ТАБЛИЦЫ
// ============================================================

// ============================================================
// COMPONENT
// ============================================================

export default function ZakupProductsSectionClient({
  skuCount,
  children,
  title = "Товары",
  sectionId = "zakup-products-table",
  showLinks = true,
}: {
  skuCount: number;
  children: ReactNode;
  title?: string;
  sectionId?: string;
  showLinks?: boolean;
}) {

  const { expanded, toggle: toggleExpanded } = useWorkspaceDisclosure();


  const [
    storageLoaded,
    setStorageLoaded,
  ] =
    useState(
      false
    );


  // ==========================================================
  // ВОССТАНАВЛИВАЕМ СОСТОЯНИЕ
  // ==========================================================

  // Task links may point to a specific calculation row.
  useEffect(() => {
    setStorageLoaded(true);
    const code = new URLSearchParams(location.search).get("taskProduct");
    if (!code || code.startsWith("plan:")) return;
    const frame = requestAnimationFrame(() => {
      toggleExpanded();
      requestAnimationFrame(() => {
        const row = Array.from(document.querySelectorAll<HTMLElement>("[data-task-item]")).find(el=>el.dataset.taskItem===code);
        row?.scrollIntoView({block:"center"});
        row?.animate([{outline:"2px solid #149268"},{outline:"2px solid transparent"}],3000);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // ==========================================================
  // ПЕРЕКЛЮЧЕНИЕ
  // ==========================================================



  return (

    <section
      className=
        "section zakup-products-section zakup-products-collapsible"
    >

      <div className="zakup-products-header">
        <button
          type="button"
  
          className=
            "zakup-products-toggle"
  
          onClick={
            toggleExpanded
          }
  
          aria-expanded={
            expanded
          }
  
          aria-controls={sectionId}
        >
  
          <span
            className=
              "zakup-products-icon"
          >
  
            <TableGridIcon />
  
          </span>
  
  
          <span
            className=
              "zakup-products-toggle-copy"
          >
  
            <strong
              className=
                "zakup-products-toggle-title"
            >
              {title} ({skuCount})
            </strong>
  
  

          </span>
  
        </button>

        {showLinks && (
        <nav className="zakup-products-header-links" aria-label="Связанные разделы товаров">
          <ButtonLink href="/stocks" variant="secondary" className="navigation-button">
            Остатки
          </ButtonLink>
          <ButtonLink href="/zakup/reference" variant="secondary" className="navigation-button">
            Товары и упаковка
          </ButtonLink>
        </nav>
        )}
      </div>


      {
        storageLoaded
        &&
        expanded

          ? (

            <div
              id={sectionId}

              className=
                "zakup-products-table-content"
            >
              {
                children
              }
            </div>

          )

          : null
      }

    </section>

  );

}
