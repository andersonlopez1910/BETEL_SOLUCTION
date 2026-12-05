"use client";

import {
  financialFrameworks,
  inventoryAccounts,
  inventoryMethods,
  inventorySystems,
  negativeStockOptions,
  type FinancialFramework,
  type InventoryPolicy,
} from "@betel/contracts/inventory-policy";
import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { apiGet, apiPut } from "../lib/api";
import { useSession } from "./billing-report-common";

const endpoint = "/v1/organization/inventory-policy";
const frameworkPage = "/configuracion/informacion-contable";
const defaults: InventoryPolicy = {
  sistema: "PERMANENTE",
  metodo: "PROMEDIO_PONDERADO",
  cuentas: {},
  stockNegativo: "BLOQUEAR",
  multiplesBodegas: false,
  lotes: false,
  seriales: false,
  vencimientos: false,
  diasAlerta: [90, 60, 30, 15],
  evaluarDeterioro: true,
  bloquearPeriodosCerrados: true,
  fechaEfectiva: "",
};
type Settings = { financialFramework: FinancialFramework | null; inventoryPolicy: InventoryPolicy | null };
type Response = { data: Settings; accounts: { id: string; code: string; name: string }[] };

function options(values: Record<string, string>) {
  return Object.entries(values).map(([key, label]) => (
    <option key={key} value={key}>
      {label}
    </option>
  ));
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel pos-settings-form">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function InventoryPolicySettings({ frameworkOnly = false }: { frameworkOnly?: boolean }) {
  const { can } = useSession();
  const editable = can("settings.manage");
  const [loaded, setLoaded] = useState<Response>();
  const [policy, setPolicy] = useState(defaults);
  const [framework, setFramework] = useState<FinancialFramework | "">("");
  const [alerts, setAlerts] = useState(defaults.diasAlerta.join(", "));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    apiGet<Response>(endpoint)
      .then(response => {
        if (!active) return;
        setLoaded(response);
        setFramework(response.data.financialFramework ?? "");
        if (response.data.inventoryPolicy) {
          setPolicy(response.data.inventoryPolicy);
          setAlerts(response.data.inventoryPolicy.diasAlerta.join(", "));
        }
      })
      .catch((failure: Error) => {
        if (active) setError(failure.message);
      });
    return () => {
      active = false;
    };
  }, []);

  const set = <K extends keyof InventoryPolicy>(key: K, value: InventoryPolicy[K]) => {
    setSaved(false);
    setPolicy(current => ({ ...current, [key]: value }));
  };
  const toggle = (
    key: "multiplesBodegas" | "lotes" | "seriales" | "vencimientos" | "evaluarDeterioro" | "bloquearPeriodosCerrados",
    label: string,
    disabled = false
  ) => (
    <label>
      <input
        type="checkbox"
        checked={policy[key]}
        disabled={disabled}
        onChange={event => set(key, event.target.checked)}
      />{" "}
      {label}
    </label>
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!loaded) return;
    const allowed = inventoryAccounts[policy.sistema];
    const cuentas = Object.fromEntries(
      Object.entries(policy.cuentas).filter(([key, value]) => value && Object.hasOwn(allowed, key))
    );
    const diasAlerta = [
      ...new Set(
        alerts
          .split(",")
          .map(value => value.trim())
          .filter(Boolean)
          .map(Number)
      ),
    ];
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const { data } = await apiPut<{ data: Settings }>(
        endpoint,
        frameworkOnly
          ? { financialFramework: framework, motivo: reason }
          : { inventoryPolicy: { ...policy, cuentas, diasAlerta }, motivo: reason }
      );
      setLoaded({ ...loaded, data });
      setReason("");
      setSaved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "No pudimos guardar la configuración.");
    } finally {
      setBusy(false);
    }
  }

  const current = loaded?.data.inventoryPolicy;
  const currentFramework = loaded?.data.financialFramework;
  return (
    <div className="page-content">
      <Link href="/configuracion" className="report-link">
        ‹ Volver a Configuración
      </Link>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Configuración guardada.</p>}
      {!loaded && !error && <p role="status">Cargando configuración…</p>}
      {loaded && (
        <div className="pos-settings">
          <form className="pos-settings-form inventory-policy-form" onSubmit={save}>
            <fieldset disabled={!editable || busy}>
              <Card title={frameworkOnly ? "Marco de información financiera" : "Política contable"}>
                {frameworkOnly ? (
                  <label className="field">
                    Marco de información financiera
                    <select
                      required
                      value={framework}
                      onChange={event => setFramework(event.target.value as FinancialFramework)}
                    >
                      <option value="">Selecciona un marco</option>
                      {options(financialFrameworks)}
                    </select>
                  </label>
                ) : (
                  <>
                    <p>
                      Define cómo Betel reconocerá, medirá, controlará y contabilizará los inventarios de la
                      organización. Esta configuración será utilizada de forma predeterminada por todos los productos.
                    </p>
                    <p className="report-footnote">
                      Las compras y ventas de productos que heredan esta política aplican las cuentas y el sistema
                      guardados.
                    </p>
                    <p>
                      Marco contable{" "}
                      <Link className="report-link" href={frameworkPage}>
                        {currentFramework ? financialFrameworks[currentFramework] : "Configurar información contable"}
                      </Link>
                    </p>
                    <div className="pos-grid">
                      <label className="field">
                        Sistema de inventarios
                        <select
                          value={policy.sistema}
                          onChange={event => set("sistema", event.target.value as InventoryPolicy["sistema"])}
                        >
                          {options(inventorySystems)}
                        </select>
                      </label>
                      <label className="field">
                        Método de cálculo del costo
                        <select
                          value={policy.metodo}
                          onChange={event => {
                            const metodo = event.target.value as InventoryPolicy["metodo"];
                            setSaved(false);
                            setPolicy(prev => ({
                              ...prev,
                              metodo,
                              seriales: prev.seriales || metodo === "IDENTIFICACION_ESPECIFICA",
                            }));
                          }}
                        >
                          {options(inventoryMethods)}
                        </select>
                      </label>
                      <label className="field">
                        Fecha efectiva
                        <input
                          required
                          type="date"
                          value={policy.fechaEfectiva}
                          onChange={event => set("fechaEfectiva", event.target.value)}
                        />
                      </label>
                    </div>
                    <p className="report-footnote">
                      {policy.sistema === "PERMANENTE"
                        ? "Las compras se reconocen en inventarios. Cada venta reconoce el costo y disminuye el inventario."
                        : "Las adquisiciones se registran en cuentas de compras. El costo de ventas se determina al cierre mediante inventario físico."}
                    </p>
                  </>
                )}
              </Card>
              {!frameworkOnly && (
                <>
                  <Card title="Contabilización">
                    <p>
                      <Link href="/contabilidad?tab=cuentas" className="report-link">
                        Ver plan de cuentas
                      </Link>
                    </p>
                    <div className="pos-grid">
                      {Object.entries(inventoryAccounts[policy.sistema]).map(([key, label]) => (
                        <label key={key} className="field">
                          {label}
                          <select
                            required={
                              key !== "reversionDeterioro" &&
                              key !== "consumoDirecto" &&
                              (key !== "deterioro" || policy.evaluarDeterioro)
                            }
                            value={policy.cuentas[key] ?? ""}
                            onChange={event => set("cuentas", { ...policy.cuentas, [key]: event.target.value })}
                          >
                            <option value="">Selecciona una cuenta</option>
                            {loaded.accounts.map(account => (
                              <option key={account.id} value={account.id}>
                                {account.code} · {account.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </Card>
                  <Card title="Control operacional">
                    <div className="pos-grid">
                      <label className="field">
                        Inventario negativo
                        <select
                          value={policy.stockNegativo}
                          onChange={event =>
                            set("stockNegativo", event.target.value as InventoryPolicy["stockNegativo"])
                          }
                        >
                          {options(negativeStockOptions)}
                        </select>
                      </label>
                      {toggle("multiplesBodegas", "Manejo de múltiples bodegas")}
                      {toggle("lotes", "Control por lotes", policy.vencimientos)}
                      {toggle("seriales", "Control por serial", policy.metodo === "IDENTIFICACION_ESPECIFICA")}
                      {toggle("vencimientos", "Control de vencimientos", !policy.lotes)}
                      {policy.vencimientos && (
                        <label className="field">
                          Días de alerta separados por comas
                          <input required value={alerts} onChange={event => setAlerts(event.target.value)} />
                        </label>
                      )}
                    </div>
                  </Card>
                  <Card title="Medición posterior">
                    {toggle("evaluarDeterioro", "Evaluar deterioro de inventarios")}
                  </Card>
                  <Card title="Cierres y conteos">
                    {toggle("bloquearPeriodosCerrados", "Bloquear movimientos anteriores al cierre")}
                    <p>
                      <Link className="report-link" href="/productos?tab=documentos">
                        Documentos de inventario
                      </Link>
                    </p>
                  </Card>
                </>
              )}
              <Card title="Guardar cambios">
                <label className="field">
                  Motivo del cambio
                  <textarea
                    required
                    minLength={5}
                    maxLength={500}
                    value={reason}
                    onChange={event => setReason(event.target.value)}
                  />
                </label>
                <button className="primary" disabled={!frameworkOnly && !currentFramework}>
                  Guardar
                </button>
              </Card>
            </fieldset>
          </form>
          {!frameworkOnly && (
            <aside className="panel pos-settings-form inventory-policy-summary">
              <h2>Política guardada</h2>
              {current ? (
                <dl>
                  <dt>Marco</dt>
                  <dd>{currentFramework && financialFrameworks[currentFramework]}</dd>
                  <dt>Sistema</dt>
                  <dd>{inventorySystems[current.sistema]}</dd>
                  <dt>Método</dt>
                  <dd>{inventoryMethods[current.metodo]}</dd>
                  <dt>Inventario negativo</dt>
                  <dd>{negativeStockOptions[current.stockNegativo]}</dd>
                  <dt>Bodegas</dt>
                  <dd>{current.multiplesBodegas ? "Múltiples" : "Principal"}</dd>
                  <dt>Deterioro</dt>
                  <dd>{current.evaluarDeterioro ? "Activo" : "Inactivo"}</dd>
                  <dt>Fecha efectiva</dt>
                  <dd>{current.fechaEfectiva}</dd>
                </dl>
              ) : (
                <p>Completa y guarda la política de la organización.</p>
              )}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
