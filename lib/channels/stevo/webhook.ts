/**
 * Webhook DE CONTA da Stevo — assinatura e tradução do envelope.
 *
 * PURO, como `../zernio/webhook.ts`: nada aqui toca banco, rede ou relógio
 * (o relógio entra por parâmetro). A rota faz o efeito; aqui só se decide o que
 * o corpo diz.
 *
 * ─── O envelope (documentado em tutorial.stevo.chat, "Webhooks de conta") ───
 *
 *   {
 *     "event_id": "evt_…", "type": "message.received", "attempt": 1,
 *     "instance": { "id": "<uuid>", "external_ref": "…", "engine": "smv2" },
 *     "data": { "message_id", "chat", "from", "to", "from_me", "is_group",
 *               "push_name", "timestamp", "type", "text", "media": {…} }
 *   }
 *
 * Recibos (`message.delivered`/`message.read`) trazem `data.message_ids[]`.
 *
 * ─── Por que TRADUZIR para o formato do canal intermediado ─────────────────
 *
 * A ingestão de WhatsApp por provedor externo (`../zernio/ingest.ts`) já
 * resolve contato por telefone, conversa, eco do nosso envio, desfecho
 * (entregue/lida), mídia, anúncio, follow-up e despacho do agente — ~1.200
 * linhas medidas em produção. Os eventos da Stevo têm a MESMA semântica
 * (`message.received`/`message.sent`/recibos), só com outros nomes de campo.
 * Reescrever a ingestão seria criar a segunda cópia que diverge na primeira
 * correção; traduzir o envelope é uma função pura e testável.
 *
 * ─── Assinatura ─────────────────────────────────────────────────────────────
 *
 * `X-Stevo-Signature: sha256=<hex>` = HMAC-SHA256(secret, `${timestamp}.${corpoCru}`),
 * com `X-Stevo-Timestamp` em segundos e tolerância de 5 minutos contra replay —
 * o mesmo algoritmo de `verifyWebhook` do `stevo-sdk` 2.x.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const HEADER_ASSINATURA_STEVO = "x-stevo-signature";
export const HEADER_TIMESTAMP_STEVO = "x-stevo-timestamp";

/** Tolerância contra replay, em segundos — a mesma do SDK oficial. */
export const TOLERANCIA_SEGUNDOS = 300;

/** Eventos que assinamos ao registrar o webhook de conta. */
export const EVENTOS_DO_WEBHOOK_STEVO = [
  "message.received",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "instance.connected",
  "instance.disconnected",
] as const;

export function verifyStevoSignature(
  rawBody: string,
  assinatura: string | null,
  timestamp: string | null,
  secret: string,
  agoraEmSegundos: number = Date.now() / 1000,
): boolean {
  if (!secret || !assinatura || !timestamp) return false;
  if (!/^\d+(?:\.\d+)?$/.test(timestamp)) return false;
  const ts = Number(timestamp);
  // Timestamp em milissegundos também aparece em integrações antigas; o SDK aceita os dois.
  const tsSeg = ts > 1e11 ? ts / 1000 : ts;
  if (!Number.isFinite(tsSeg) || Math.abs(agoraEmSegundos - tsSeg) > TOLERANCIA_SEGUNDOS) return false;

  const recebida = assinatura.startsWith("sha256=") ? assinatura.slice(7) : assinatura;
  if (!/^[0-9a-fA-F]+$/.test(recebida)) return false;
  const esperada = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");

  // Tamanho conferido ANTES: `timingSafeEqual` lança com buffers de tamanhos
  // diferentes, e um throw viraria 500 em vez de 401.
  const a = Buffer.from(recebida.toLowerCase(), "hex");
  const b = Buffer.from(esperada, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

type Bruto = Record<string, unknown>;
const obj = (v: unknown): Bruto | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : null;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** O id da instância que originou o evento — é por ele que a entrada acha a sessão. */
export function instanciaDoEventoStevo(rawBody: string): string | null {
  try {
    return str(obj(obj(JSON.parse(rawBody))?.instance)?.id);
  } catch {
    return null;
  }
}

/** É um corpo no formato do webhook de conta da Stevo? (`type` + `instance.id` + `event_id`) */
export function ehEnvelopeStevo(rawBody: string): boolean {
  try {
    const p = obj(JSON.parse(rawBody));
    return !!p && !!str(p.type) && !!str(p.event_id) && !!str(obj(p.instance)?.id);
  } catch {
    return false;
  }
}

/**
 * JID → dígitos do telefone. `5511999999999@s.whatsapp.net` e `5511999999999:12@…`
 * viram `5511999999999`. Identidade opaca (`…@lid`) e grupo (`…@g.us`) devolvem
 * `null`: nenhuma das duas é telefone, e casar contato por elas criaria um
 * contato com "número" que não disca.
 */
export function telefoneDoJid(jid: string | null): string | null {
  if (!jid) return null;
  const [antes, dominio] = jid.split("@");
  if (dominio && dominio !== "s.whatsapp.net" && dominio !== "c.us") return null;
  const digitos = (antes ?? "").split(":")[0]!.replace(/\D/g, "");
  return digitos.length >= 8 ? digitos : null;
}

/** Tipo de conteúdo da Stevo → tipo de anexo que a ingestão entende. */
function tipoDoAnexo(tipo: string | null, media: Bruto | null): string {
  switch (tipo) {
    case "image":
    case "video":
    case "sticker":
      return tipo;
    case "audio":
    case "ptt":
    case "voice":
      return "audio";
    default:
      return media?.voice_note === true ? "audio" : "file";
  }
}

export type TraducaoStevo =
  | { tipo: "eventos"; payloads: Bruto[] }
  | { tipo: "ignorar"; motivo: string };

/**
 * Envelope da Stevo → payload(s) no formato que `parseZernioInbound` lê.
 *
 * Devolve uma LISTA porque um recibo da Stevo confirma várias mensagens de uma
 * vez (`message_ids[]`), e a ingestão atualiza uma por evento.
 */
export function traduzirEventoStevo(envelope: unknown): TraducaoStevo {
  const p = obj(envelope);
  if (!p) return { tipo: "ignorar", motivo: "corpo_nao_e_objeto" };
  const evento = str(p.type);
  const instancia = str(obj(p.instance)?.id);
  const d = obj(p.data);
  if (!evento || !instancia || !d) return { tipo: "ignorar", motivo: "envelope_incompleto" };

  // Grupos ficam fora da Etapa 1 (`groups: "none"` na matriz de capabilities).
  if (d.is_group === true) return { tipo: "ignorar", motivo: "grupo" };

  const account = { id: instancia };
  const chat = str(d.chat);
  const telefoneDoChat = telefoneDoJid(chat);

  if (evento === "message.delivered" || evento === "message.read") {
    const ids = Array.isArray(d.message_ids) ? d.message_ids.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
    if (ids.length === 0 || !telefoneDoChat) return { tipo: "ignorar", motivo: "recibo_sem_ids" };
    return {
      tipo: "eventos",
      payloads: ids.map((id) => ({
        event: evento,
        account,
        statusAt: str(d.timestamp),
        message: { platform: "whatsapp", conversationId: telefoneDoChat, platformMessageId: id },
      })),
    };
  }

  if (evento === "message.failed") {
    const id = str(d.message_id);
    if (!id || !telefoneDoChat) return { tipo: "ignorar", motivo: "falha_sem_id" };
    const erro = obj(d.error);
    return {
      tipo: "eventos",
      payloads: [
        {
          event: evento,
          account,
          statusAt: str(d.timestamp),
          error: { code: erro?.code ?? null, title: str(erro?.message) ?? str(d.reason) ?? null },
          message: { platform: "whatsapp", conversationId: telefoneDoChat, platformMessageId: id },
        },
      ],
    };
  }

  if (evento !== "message.received" && evento !== "message.sent") {
    return { tipo: "ignorar", motivo: "evento_sem_interesse" };
  }

  const id = str(d.message_id);
  // Sem telefone no chat (identidade opaca @lid) não há como casar o contato na
  // Etapa 1; o evento fica no arquivo do webhook para reprocessar quando houver.
  if (!id || !telefoneDoChat) return { tipo: "ignorar", motivo: "mensagem_sem_telefone" };

  const saida = d.from_me === true;
  const media = obj(d.media);
  const urlDaMidia = str(media?.url);
  const attachments = urlDaMidia
    ? [{ type: tipoDoAnexo(str(d.type), media), url: urlDaMidia }]
    : [];
  const nome = str(d.push_name);

  return {
    tipo: "eventos",
    payloads: [
      {
        event: evento,
        account,
        message: {
          platform: "whatsapp",
          // A Stevo endereça por telefone, não por thread própria: o "id da
          // conversa no provedor" é o próprio número, estável nas duas direções.
          conversationId: telefoneDoChat,
          platformMessageId: id,
          direction: saida ? "outgoing" : "incoming",
          text: str(d.text) ?? str(media?.file_name),
          attachments,
          sentAt: str(d.timestamp),
          // Na saída o remetente somos nós; quem está do outro lado vai em `conversation`.
          ...(saida ? {} : { sender: { phoneNumber: `+${telefoneDoChat}`, name: nome } }),
        },
        ...(saida ? { conversation: { participantId: telefoneDoChat, participantName: null } } : {}),
      },
    ],
  };
}
