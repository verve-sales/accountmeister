import { Segmented } from "@/components/ViewSwitch";

/**
 * e153: Moco an einem Ort – „Nicht im Gleichlauf“, „In Moco nachzuziehen“ und „Import und Verbindung“ sind drei Reiter
 * derselben Sache. Jede der drei Seiten zeigt diese Leiste; der Menüpunkt bleibt einer.
 */
export function MocoTabs({ active, counts, showImport }: { active: "gleichlauf" | "nachziehen" | "import"; counts?: { gleichlauf?: number; nachziehen?: number }; showImport: boolean }) {
  return (
    <Segmented
      label="Abgleich mit Moco"
      items={[
        { href: "/gleichlauf", label: "Nicht im Gleichlauf", active: active === "gleichlauf", count: counts?.gleichlauf },
        { href: "/uebergaben", label: "In Moco nachzuziehen", active: active === "nachziehen", count: counts?.nachziehen },
        ...(showImport ? [{ href: "/moco", label: "Import und Verbindung", active: active === "import" }] : []),
      ]}
    />
  );
}
