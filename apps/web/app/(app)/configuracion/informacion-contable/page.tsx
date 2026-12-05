import { AppShell } from "../../../../components/app-shell";
import { InventoryPolicySettings } from "../../../../components/inventory-policy-settings";

export default function Page() {
  return (
    <AppShell title="Información contable">
      <InventoryPolicySettings frameworkOnly />
    </AppShell>
  );
}
