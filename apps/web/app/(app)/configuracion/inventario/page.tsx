import { AppShell } from "../../../../components/app-shell";
import { InventoryPolicySettings } from "../../../../components/inventory-policy-settings";

export default function Page() {
  return (
    <AppShell title="Política general de inventarios">
      <InventoryPolicySettings />
    </AppShell>
  );
}
