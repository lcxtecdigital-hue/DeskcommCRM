/**
 * Cliente HTTP da API de Gestão da Stevo (`https://openapi.stevo.chat`).
 *
 * ─── Por que a API de Gestão, e não o servidor da instância direto ──────────
 *
 * Cada instância da Stevo roda num servidor próprio, com token próprio
 * (`server_url` + `token`). Falar direto com ele exigiria guardar UM segredo por
 * número e reaprender o endereço a cada `restart`/`recreate`. A API de Gestão
 * resolve isso do lado de lá: uma chave de CONTA (`stevo_sk_…`) e o id da
 * instância bastam — e ela ainda oferece `Idempotency-Key` no envio, que o
 * servidor da instância não tem.
 *
 * ─── Onde mora a chave ──────────────────────────────────────────────────────
 *
 * No `.env` da instalação (`STEVO_API_KEY`), lida via `valorDaInstalacao` para a
 * tela de configuração poder sobrescrever no futuro. O modelo de negócio desta
 * instalação é o do revendedor: UMA conta Stevo, várias instâncias (uma por
 * cliente), e cada organização guarda só o id da SUA instância.
 *
 * O contrato de erro da API é `{ error: { code, message, request_id, retryable } }`,
 * e respostas de sucesso podem vir embrulhadas em `{ data }` — o mesmo
 * desembrulho que o SDK oficial faz (`payload?.data ?? payload`).
 */
import { valorDaInstalacao } from "@/lib/instalacao/config";

export const STEVO_BASE_URL_PADRAO = "https://openapi.stevo.chat";

/** Chave de conta da Stevo. Nome igual ao da variável do `.env`. */
export const CHAVE_DA_API = "STEVO_API_KEY";
/** Base da API de Gestão. Só muda em teste/homologação. */
export const CHAVE_DA_BASE = "STEVO_API_BASE_URL";

/** Teto de espera por chamada. O envio é o caminho mais lento medido no SDK (60 s); aqui 30 s basta. */
const TIMEOUT_MS = 30_000;

export class StevoApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly requestId: string | null,
    readonly retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "StevoApiError";
  }
}

/**
 * A chave em vigor, SÍNCRONA, só do ambiente. Existe porque
 * `ChannelAdapter.isConfigured()` é síncrono e não pode ir ao banco.
 */
export function chaveDoAmbiente(): string | null {
  const v = process.env[CHAVE_DA_API]?.trim();
  return v && v.startsWith("stevo_sk_") ? v : null;
}

export async function credenciaisStevo(): Promise<{ apiKey: string; baseUrl: string } | null> {
  const chave = (await valorDaInstalacao(CHAVE_DA_API)).valor?.trim() ?? null;
  if (!chave || !chave.startsWith("stevo_sk_")) return null;
  const base = (await valorDaInstalacao(CHAVE_DA_BASE)).valor?.trim() || STEVO_BASE_URL_PADRAO;
  return { apiKey: chave, baseUrl: base.replace(/\/+$/, "") };
}

export async function stevoRequest<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const creds = await credenciaisStevo();
  if (!creds) {
    throw new StevoApiError(0, "stevo_not_configured", "STEVO_API_KEY ausente ou inválida.", false, null, null);
  }

  const res = await fetch(`${creds.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${creds.apiKey}`,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // Nunca seguir redirect com a chave no header para um host que o corpo escolheu.
    redirect: "manual",
  });

  const texto = await res.text();
  let json: unknown = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const erro = (json as { error?: { code?: string; message?: string; retryable?: boolean; request_id?: string } } | null)
      ?.error;
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new StevoApiError(
      res.status,
      erro?.code ?? `http_${res.status}`,
      erro?.message ?? `Stevo respondeu ${res.status}`,
      erro?.retryable ?? (res.status === 429 || res.status >= 500),
      erro?.request_id ?? res.headers.get("x-request-id"),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }

  const embrulhado = json as { data?: unknown } | null;
  return ((embrulhado && typeof embrulhado === "object" && "data" in embrulhado ? embrulhado.data : json) ??
    null) as T;
}

/** Instância como a API de Gestão descreve (`GET /v1/instances/{id}`). Só os campos que usamos. */
export interface StevoInstancia {
  id: string;
  name: string | null;
  connected: boolean;
  phone_number: string | null;
  profile_name: string | null;
  is_official_api: boolean;
  engine: string | null;
}

export async function buscarInstancia(id: string): Promise<StevoInstancia> {
  const bruto = await stevoRequest<Record<string, unknown>>("GET", `/v1/instances/${encodeURIComponent(id)}`);
  const inst = (bruto && typeof bruto.instance === "object" ? bruto.instance : bruto) as Record<string, unknown>;
  return {
    id: String(inst.id ?? id),
    name: typeof inst.name === "string" ? inst.name : null,
    connected: inst.connected === true,
    phone_number: typeof inst.phone_number === "string" ? inst.phone_number : null,
    profile_name: typeof inst.profile_name === "string" ? inst.profile_name : null,
    is_official_api: inst.is_official_api === true,
    engine: typeof inst.engine === "string" ? inst.engine : null,
  };
}
