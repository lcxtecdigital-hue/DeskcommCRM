/**
 * Adapter do canal Stevo — WhatsApp por QR, hospedado pela Stevo.
 *
 * Burro de propósito, como os irmãos: traduz formato e nada mais. Janela,
 * limite e horário vivem na cadeia `before_send`
 * (`docs/doctrine/restricao-de-canal.md`).
 *
 * ─── O que ele é, em uma frase ───────────────────────────────────────────────
 *
 * O mesmo WhatsApp não oficial do canal por QR (aparelho pareado, risco de
 * banimento, sem template, sem janela de 24 h), só que o motor roda na Stevo e
 * não num contêiner desta instalação. Por isso a matriz de capabilities copia o
 * perfil CONSERVADOR do canal por QR (`banRisk: true`) e não o do oficial.
 *
 * ─── Endereçamento ───────────────────────────────────────────────────────────
 *
 *   - `sessionRef` = id da instância na Stevo (`channel_sessions.stevo_instance_id`);
 *   - `to` = telefone em dígitos (E.164 sem `+`), o que a API de Gestão espera.
 *
 * Envio por `POST /v1/instances/{id}/messages` da API de Gestão (o "proxy" do
 * SDK oficial): `{ to, text }` ou `{ to, media_url, media_type, caption, filename }`.
 * A resposta traz `message_id` (no SM v2, sempre).
 */
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";

import { marcaDeEspera } from "../erro-da-plataforma";
import { FalhaDeEnvioDoCanal, naturezaDoStatusHttp } from "../falha-de-envio";
import { chaveDoAmbiente, credenciaisStevo, stevoRequest, StevoApiError } from "../stevo/client";
import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";

const CODIGOS = {
  notConfigured: "stevo_not_configured",
  sendFailed: "stevo_error",
  unknownError: "stevo_unknown",
  throttled: "stevo_throttled",
} as const;

/** Só dígitos. `+55 (21) 99788-1252` → `5521997881252`. */
function digitos(bruto: string): string {
  return bruto.replace(/\D/g, "");
}

type TipoDeMidiaStevo = "image" | "video" | "audio" | "document";

function tipoDeMidia(kind: string): TipoDeMidiaStevo {
  switch (kind) {
    case "image":
    case "video":
    case "audio":
      return kind;
    default:
      return "document";
  }
}

interface RespostaDoEnvio {
  sent?: boolean;
  message_id?: string | null;
  replayed?: boolean;
}

export const stevoAdapter: ChannelAdapter = {
  provider: "stevo",

  /**
   * Telefone em dígitos. Grupo devolve `null` (fora da Etapa 1: `groups: "none"`).
   * Contato só com identidade opaca (`lid:`) também: a API de Gestão endereça
   * por número, e mandar um id opaco como `to` seria recusado.
   */
  resolveRecipient(input: RecipientInput): string | null {
    if (input.isGroup) return null;
    const doIdentity = input.waIdentity?.startsWith("phone:") ? input.waIdentity.slice("phone:".length) : null;
    const bruto = doIdentity ?? input.phoneNumber ?? null;
    if (!bruto) return null;
    const d = digitos(bruto);
    return d.length >= 8 ? d : null;
  },

  /** A chave é da INSTALAÇÃO (`.env`), então dá para responder sem ir ao banco. */
  isConfigured(): boolean {
    return chaveDoAmbiente() !== null;
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    await envelope.beforeSend?.();

    let corpo: Record<string, unknown>;
    if (envelope.kind === "text") {
      const texto = envelope.body?.trim();
      if (!texto) throw new Error("stevo_empty_body: mensagem de texto sem corpo.");
      corpo = { to: envelope.to, text: envelope.body };
    } else if (envelope.media?.url && ["image", "video", "audio", "document", "sticker"].includes(envelope.kind)) {
      corpo = {
        to: envelope.to,
        media_url: envelope.media.url,
        media_type: tipoDeMidia(envelope.kind),
        ...(envelope.media.caption ?? envelope.body ? { caption: envelope.media.caption ?? envelope.body } : {}),
        ...(envelope.media.filename ? { filename: envelope.media.filename } : {}),
      };
    } else {
      // Localização, contato e template ficam para a Etapa 2. Lançar (e não
      // devolver `externalId: null`) impede o handler de gravar "enviado".
      throw new FalhaDeEnvioDoCanal(
        `stevo_kind_not_supported: este canal ainda não envia ${envelope.kind}.`,
        "permanente",
      );
    }

    let r: RespostaDoEnvio | null;
    try {
      r = await stevoRequest<RespostaDoEnvio>(
        "POST",
        `/v1/instances/${encodeURIComponent(envelope.sessionRef)}/messages`,
        corpo,
      );
    } catch (err) {
      if (err instanceof StevoApiError) {
        if (err.code === "stevo_not_configured") throw new Error(`${CODIGOS.notConfigured}: ${err.message}`);
        if (err.status === 429) {
          throw new Error(`${CODIGOS.throttled}: 429 ${err.message}${marcaDeEspera(err.retryAfterSeconds)}`.trim());
        }
        // `not_ready` = instância desconectada (QR a ler). É transitório do ponto
        // de vista da mensagem: volta a sair quando o número reconectar.
        const natureza = err.code === "not_ready" ? "transitoria" : naturezaDoStatusHttp(err.status || 502);
        throw new FalhaDeEnvioDoCanal(
          `${CODIGOS.sendFailed}: ${err.status} ${err.code} ${err.message}`.trim(),
          natureza,
          err.status || undefined,
          err.code,
        );
      }
      throw err;
    }

    const id = r?.message_id ?? null;
    if (!id) {
      throw new Error("stevo_send_without_id: a Stevo aceitou o envio sem devolver message_id.");
    }
    return { externalId: id };
  },

  /**
   * Baixa a mídia que o cliente mandou. A URL vem do PAYLOAD do webhook: guarda
   * contra SSRF antes de buscar, e a chave da conta só vai junto quando o host é
   * a própria API da Stevo — nunca para um host que o corpo escolheu.
   */
  async fetchInboundMedia(input: ChannelTenantScope & {
    sessionRef: string;
    url: string;
    hintMime?: string | null;
  }) {
    assertSafeOutboundUrl(input.url);
    const destino = new URL(input.url);
    await assertDestinoResolvidoSeguro(destino.hostname);

    const creds = await credenciaisStevo();
    const ehDaApi = creds ? destino.origin === new URL(creds.baseUrl).origin : false;
    const res = await fetch(input.url, {
      headers: ehDaApi && creds ? { Authorization: `Bearer ${creds.apiKey}` } : {},
      redirect: ehDaApi ? "follow" : "manual",
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`stevo_media_failed: ${res.status} ${res.statusText}`.trim());

    const buffer = Buffer.from(await res.arrayBuffer());
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || input.hintMime || "application/octet-stream";
    return { buffer, mime };
  },

  /** A instância ainda está pareada? (`connected` da API de Gestão.) */
  async checkHealth(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth> {
    void input.organizationId;
    try {
      const inst = await stevoRequest<{ connected?: boolean; instance?: { connected?: boolean } }>(
        "GET",
        `/v1/instances/${encodeURIComponent(input.sessionRef)}`,
      );
      const conectada = inst?.connected ?? inst?.instance?.connected ?? false;
      return conectada
        ? { reachable: true, status: "WORKING", detail: null }
        : {
            reachable: true,
            status: "SCAN_QR_CODE",
            detail: "A instância na Stevo está desconectada — leia o QR de novo.",
          };
    } catch (err) {
      // Não deu para perguntar ≠ canal caído: quem lê decide não abrir aviso por isso.
      return {
        reachable: false,
        status: null,
        detail: err instanceof StevoApiError ? `${err.status} ${err.code}` : "Stevo indisponível",
      };
    }
  },

  codes: CODIGOS,
};
