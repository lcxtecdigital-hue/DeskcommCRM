/**
 * Conexão POR INSTÂNCIA com a Stevo — o servidor SM v2 da própria instância.
 *
 * ─── Por que existe, ao lado da API de Gestão (`./client.ts`) ──────────────
 *
 * A API de Gestão usa a chave da CONTA e só alcança as instâncias daquela
 * conta. Na operação de revenda isso não fecha: cada cliente pode ter a
 * instância numa conta diferente. O painel da Stevo mostra, em "Dados para
 * integração", os três dados que bastam para falar com UMA instância — o id/nome,
 * o servidor (`https://sm-xxxx.stevo.chat`) e a API key da instância. É o mesmo
 * modelo que outros sistemas integrados à Stevo usam, e não pede nada na VPS.
 *
 * ─── Contrato do servidor (StevoManager v2, OpenAPI que o dono enviou) ──────
 *
 *   - autenticação: header `apikey: <API key da instância>`;
 *   - `GET  /instance/status`        → estado da sessão;
 *   - `POST /instance/connect`       → `{ webhookUrl, subscribe[], immediate }`;
 *   - `POST /send/text`              → `{ number, text }`;
 *   - `POST /send/media`             → `{ number, url, type, caption, filename }`.
 *
 * As respostas são `additionalProperties: true` no documento: os leitores daqui
 * procuram o campo em mais de um lugar e dizem quando não acham.
 *
 * ─── Guarda do servidor ─────────────────────────────────────────────────────
 *
 * A URL do servidor é digitada na tela e recebe a API key no header. Sem
 * guarda, um endereço apontado para a rede interna (ou para um host qualquer)
 * receberia a chave. Só `https://` em `*.stevo.chat` passa; outra hospedagem
 * entra por `STEVO_SERVER_HOST_SUFFIX` no `.env`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { CHANNEL_PROVIDER_STEVO } from "../capabilities";

const TIMEOUT_MS = 30_000;

/**
 * Eventos que pedimos ao servidor da instância no webhook nativo. A lista
 * válida está na API de Gestão (`InstanceWebhookInput.events`): ALL, MESSAGE,
 * SEND_MESSAGE, READ_RECEIPT, CONNECTION, QRCODE. `ALL` traria presença e
 * digitação, que este canal não usa; QRCODE não interessa depois de pareado.
 */
export const EVENTOS_DO_WEBHOOK_NATIVO = ["MESSAGE", "SEND_MESSAGE", "READ_RECEIPT", "CONNECTION"] as const;

export class StevoServidorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StevoServidorError";
  }
}

/** Sufixos de host aceitos para o servidor da instância. */
function sufixosPermitidos(): string[] {
  const extra = (process.env.STEVO_SERVER_HOST_SUFFIX ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
  return ["stevo.chat", ...extra];
}

/**
 * Normaliza e valida o endereço do servidor. Aceita só o host do painel ou a
 * URL completa; devolve a origem (`https://host`) ou `null` quando não serve.
 */
export function servidorValido(entrada: string): string | null {
  const bruto = entrada.trim();
  if (!bruto) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(bruto) ? bruto : `https://${bruto}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const permitido = sufixosPermitidos().some((s) => host === s || host.endsWith(`.${s}`));
  return permitido ? `https://${host}` : null;
}

export interface CredenciaisDaInstancia {
  servidor: string;
  apiKey: string;
}

/** Chamada ao servidor da instância. Lança `StevoServidorError` em resposta não-2xx. */
export async function pedirAoServidor<T = unknown>(
  creds: CredenciaisDaInstancia,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const servidor = servidorValido(creds.servidor);
  if (!servidor) throw new StevoServidorError(0, "servidor_invalido");
  const res = await fetch(`${servidor}${path}`, {
    method,
    headers: {
      apikey: creds.apiKey,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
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
    const msg =
      (json as { message?: string; error?: string | { message?: string } } | null)?.message ??
      (typeof (json as { error?: unknown } | null)?.error === "string"
        ? ((json as { error: string }).error)
        : ((json as { error?: { message?: string } } | null)?.error?.message ?? null));
    throw new StevoServidorError(res.status, msg ?? `Stevo respondeu ${res.status}`);
  }
  return json as T;
}

type Bruto = Record<string, unknown>;
const obj = (v: unknown): Bruto | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : null);

/** Procura um campo em profundidade curta (data/instance/status…). */
function acharValor(raiz: unknown, chaves: string[], profundidade = 3): unknown {
  const o = obj(raiz);
  if (!o || profundidade < 0) return undefined;
  for (const k of chaves) if (k in o) return o[k];
  for (const v of Object.values(o)) {
    const achado = acharValor(v, chaves, profundidade - 1);
    if (achado !== undefined) return achado;
  }
  return undefined;
}

export interface EstadoDaInstancia {
  conectada: boolean;
  telefone: string | null;
  nome: string | null;
}

/** `GET /instance/status` lido de forma tolerante. */
export function lerEstado(resposta: unknown): EstadoDaInstancia {
  const conectadoBruto = acharValor(resposta, ["connected", "Connected", "loggedIn", "LoggedIn", "isConnected"]);
  const estadoTexto = acharValor(resposta, ["status", "state", "Status"]);
  const conectada =
    conectadoBruto === true ||
    (typeof estadoTexto === "string" && /^(open|connected|online|working)$/i.test(estadoTexto));
  const jid = acharValor(resposta, ["jid", "JID", "phone", "number", "phoneNumber", "wid"]);
  const telefone = typeof jid === "string" ? jid.split("@")[0]!.split(":")[0]!.replace(/\D/g, "") || null : null;
  const nome = acharValor(resposta, ["pushName", "PushName", "name", "profileName"]);
  return { conectada, telefone, nome: typeof nome === "string" && nome ? nome : null };
}

export async function estadoDaInstancia(creds: CredenciaisDaInstancia): Promise<EstadoDaInstancia> {
  return lerEstado(await pedirAoServidor(creds, "GET", "/instance/status"));
}

/** Registra o webhook nativo da instância (o mesmo "Webhook" de Configurações no painel). */
export async function registrarWebhookNativo(creds: CredenciaisDaInstancia, webhookUrl: string): Promise<void> {
  await pedirAoServidor(creds, "POST", "/instance/connect", {
    webhookUrl,
    subscribe: [...EVENTOS_DO_WEBHOOK_NATIVO],
    immediate: true,
  });
}

/** O id da mensagem na resposta do envio (SM v2: `data.Info.ID`, pelo SDK oficial). */
export function idDoEnvio(resposta: unknown): string | null {
  const info = obj(acharValor(resposta, ["Info", "info"]));
  const candidatos = [
    info?.ID,
    info?.Id,
    info?.id,
    acharValor(resposta, ["messageId", "message_id", "MessageID", "ID", "Id"]),
    obj(acharValor(resposta, ["key"]))?.id,
  ];
  for (const c of candidatos) if (typeof c === "string" && c.length > 0) return c;
  return null;
}

/**
 * As credenciais da instância desta sessão (por organização + id da instância),
 * ou `null` quando a sessão foi conectada pela chave da conta.
 */
export async function credenciaisDaSessao(
  admin: SupabaseClient,
  lookup: { organizationId: string; instanceId: string },
): Promise<CredenciaisDaInstancia | null> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("stevo_server_url, stevo_instance_token_encrypted")
      .eq("organization_id", lookup.organizationId)
      .eq("provider", CHANNEL_PROVIDER_STEVO)
      .eq("stevo_instance_id", lookup.instanceId);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error(`stevo_creds_lookup_failed: ${error.message ?? ""}`.trim());
  const linha = data as { stevo_server_url?: string | null; stevo_instance_token_encrypted?: unknown } | null;
  if (!linha?.stevo_server_url || !linha.stevo_instance_token_encrypted) return null;
  const apiKey = await decryptWebhookSecret(admin, linha.stevo_instance_token_encrypted as string);
  if (!apiKey) return null;
  return { servidor: linha.stevo_server_url, apiKey };
}

/**
 * O arquivo na resposta de `/message/downloadimage`. O documento não descreve
 * a resposta (`additionalProperties: true`): aceita base64 cru ou `data:` URI,
 * no primeiro campo de texto longo que achar em `data`/`base64`/`file`/`media`.
 */
export function arquivoDaResposta(resposta: unknown): { buffer: Buffer; mime: string | null } | null {
  const candidato = acharValor(resposta, ["base64", "Base64", "data", "Data", "file", "media", "content"]);
  const texto =
    typeof candidato === "string"
      ? candidato
      : typeof acharValor(candidato, ["base64", "data", "file"]) === "string"
        ? (acharValor(candidato, ["base64", "data", "file"]) as string)
        : null;
  if (!texto || texto.length < 16) return null;
  const dataUri = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(texto);
  const b64 = dataUri ? dataUri[2]! : texto;
  if (!/^[A-Za-z0-9+/=_\s-]+$/.test(b64)) return null;
  const buffer = Buffer.from(b64.replace(/\s/g, ""), "base64");
  if (buffer.length === 0) return null;
  const mimeDaResposta = acharValor(resposta, ["mimetype", "mimeType", "Mimetype"]);
  return {
    buffer,
    mime: dataUri ? dataUri[1]! : typeof mimeDaResposta === "string" ? mimeDaResposta : null,
  };
}
