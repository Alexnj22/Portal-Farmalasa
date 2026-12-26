// Qué sucursales ve y elige un CLIENTE (2026-12-24), en un solo lugar.
// Si la fila no trae `oculta`, cuenta como visible: se lee con `*` para que la
// función sirva igual antes y después de crear la columna.
type Fila = { id: number; type?: string | null; oculta?: boolean | null };

export const atiendeClientes = (b: Fila | null | undefined): boolean => b?.type === "FARMACIA" && b.oculta !== true;

// deno-lint-ignore no-explicit-any
export async function farmaciasParaClientes(admin: any): Promise<{ data: any[] | null; error: any }> {
  const { data, error } = await admin.from("branches").select("*").eq("type", "FARMACIA").order("name");
  return error ? { data: null, error } : { data: (data ?? []).filter(atiendeClientes), error: null };
}

/** La sucursal si un cliente la puede elegir; si no, `data: null`. */
// deno-lint-ignore no-explicit-any
export async function farmaciaParaCliente(admin: any, id: number): Promise<{ data: any | null; error: any }> {
  const { data, error } = await admin.from("branches").select("*").eq("id", id).maybeSingle();
  return error ? { data: null, error } : { data: atiendeClientes(data) ? data : null, error: null };
}
