/**
 * Webhook NATIVO do servidor SM v2 (o "Webhook" de Configurações de cada
 * instância no painel da Stevo) → payloads que a ingestão do canal entende.
 *
 * PURO, como `./webhook.ts`.
 *
 * ─── O que se sabe do formato, e o que NÃO se sabe ──────────────────────────
 *
 * O SM v2 é construído sobre o whatsmeow (a OpenAPI que o dono enviou descreve
 * as mensagens com os tipos `waE2E.*` dele, e o SDK oficial lê o id do envio em
 * `data.Info.ID`). Eventos do whatsmeow serializados chegam como
 * `{ Info: { Chat, Sender, IsFromMe, IsGroup, ID, PushName, Timestamp }, Message: {…} }`
 * e recibos como `{ Chat, MessageIDs: […], Type }`.
 *
 * O ENVELOPE em volta disso (se vem em `event`, `data`, `body` ou solto) não está
 * documentado em lugar nenhum que tenhamos lido. Por isso o leitor PROCURA o
 * objeto com `Info` + `Message` (ou com `MessageIDs`) em vez de presumir um
 * caminho — e o que ele não reconhecer fica no arquivo do webhook
 * (`webhook_events_log`), com o corpo cru, para ajustar este arquivo na primeira
 * mensagem real. Nada aqui inventa conteúdo: campo que não achou fica `null`.
 */
import { telefoneDoJid } from "./webhook";

type Bruto = Record<string, unknown>;
const obj = (v: unknown): Bruto | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Busca em largura um objeto que satisfaça `teste` (profundidade curta). */
function acharObjeto(raiz: unknown, teste: (o: Bruto) => boolean, profundidade = 4): Bruto | null {
  let fila: Array<{ v: unknown; d: number }> = [{ v: raiz, d: 0 }];
  while (fila.length > 0) {
    const proxima: typeof fila = [];
    for (const { v, d } of fila) {
      const o = obj(v);
      if (!o) continue;
      if (teste(o)) return o;
      if (d < profundidade) for (const filho of Object.values(o)) proxima.push({ v: filho, d: d + 1 });
    }
    fila = proxima;
  }
  return null;
}

/** O texto de uma mensagem do WhatsApp, onde quer que o tipo o guarde. */
export function textoDaMensagem(m: Bruto | null): string | null {
  if (!m) return null;
  const direto = str(m.conversation) ?? str(m.Conversation);
  if (direto) return direto;
  const tipos = [
    ["extendedTextMessage", "text"],
    ["imageMessage", "caption"],
    ["videoMessage", "caption"],
    ["documentMessage", "caption"],
    ["documentMessage", "fileName"],
    ["buttonsResponseMessage", "selectedDisplayText"],
    ["listResponseMessage", "title"],
  ] as const;
  for (const [tipo, campo] of tipos) {
    const t = str(obj(m[tipo])?.[campo]);
    if (t) return t;
  }
  // Mensagem temporária/"ver uma vez" embrulha a original.
  for (const emb of ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2"]) {
    const interna = obj(obj(m[emb])?.message);
    if (interna) return textoDaMensagem(interna);
  }
  return null;
}

/** Prefixo do ponteiro de mídia deste canal (ver `ponteiroDeMidia`). */
export const PREFIXO_MIDIA_STEVO = "stevo-midia:";

/** Tipo de mídia do WhatsApp → tipo de anexo da ingestão. */
const MIDIAS: ReadonlyArray<readonly [string, string]> = [
  ["audioMessage", "audio"],
  ["imageMessage", "image"],
  ["videoMessage", "video"],
  ["documentMessage", "document"],
  ["stickerMessage", "sticker"],
];

/**
 * O PONTEIRO da mídia, gravado como "URL" do anexo.
 *
 * O arquivo do WhatsApp vem cifrado; quem baixa e decifra é o servidor da
 * instância, em `POST /message/downloadimage` com `{ message: <a mensagem> }`
 * (OpenAPI do SM v2, `DownloadMediaStruct`). Então o que precisa ficar guardado
 * até o worker de mídia rodar é o PEDAÇO da mensagem que descreve o arquivo
 * (chave, caminho, mimetype) — não uma URL pública, que não existe.
 */
export function ponteiroDeMidia(m: Bruto | null): { type: string; url: string } | null {
  if (!m) return null;
  for (const [chave, tipo] of MIDIAS) {
    const midia = obj(m[chave]);
    if (midia) {
      const json = JSON.stringify({ [chave]: midia });
      return { type: tipo, url: PREFIXO_MIDIA_STEVO + Buffer.from(json, "utf8").toString("base64url") };
    }
  }
  return null;
}

/** O pedaço da mensagem guardado no ponteiro, ou `null` se não for um ponteiro deste canal. */
export function lerPonteiroDeMidia(url: string): Bruto | null {
  if (!url.startsWith(PREFIXO_MIDIA_STEVO)) return null;
  try {
    return obj(JSON.parse(Buffer.from(url.slice(PREFIXO_MIDIA_STEVO.length), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/** Que tipo de mídia veio (para dizer ao operador o que chegou, sem inventar conteúdo). */
function tipoDeMidia(m: Bruto | null): string | null {
  if (!m) return null;
  if (m.imageMessage) return "imagem";
  if (m.videoMessage) return "vídeo";
  if (m.audioMessage) return "áudio";
  if (m.documentMessage) return "documento";
  if (m.stickerMessage) return "figurinha";
  if (m.locationMessage) return "localização";
  if (m.contactMessage) return "contato";
  return null;
}

/** Telefone do outro lado: o chat, ou o JID alternativo quando o chat é identidade opaca (@lid). */
function telefoneDoContato(info: Bruto): string | null {
  return (
    telefoneDoJid(str(info.Chat)) ??
    telefoneDoJid(str(info.SenderAlt)) ??
    telefoneDoJid(str(info.RecipientAlt)) ??
    telefoneDoJid(str(info.ChatAlt)) ??
    (info.IsFromMe === true ? null : telefoneDoJid(str(info.Sender)))
  );
}

function dataIso(v: unknown): string | null {
  if (typeof v === "string" && v) return v;
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v > 1e11 ? v : v * 1000).toISOString();
  return null;
}

export type TraducaoNativa =
  | { tipo: "eventos"; payloads: Bruto[] }
  | { tipo: "ignorar"; motivo: string };

/**
 * Corpo do webhook nativo → payload(s) no formato de `parseZernioInbound`.
 *
 * `instanceId` é o da SESSÃO (quem recebeu é conhecido pelo token do caminho),
 * não lido do corpo.
 */
export function traduzirEventoNativo(corpo: unknown, instanceId: string): TraducaoNativa {
  const account = { id: instanceId };

  // ── Recibo de entrega/leitura ────────────────────────────────────────────
  const recibo = acharObjeto(corpo, (o) => Array.isArray(o.MessageIDs) || Array.isArray(o.MessageIds));
  if (recibo) {
    const ids = ((recibo.MessageIDs ?? recibo.MessageIds) as unknown[]).filter(
      (x): x is string => typeof x === "string" && x.length > 0,
    );
    const tipo = String(recibo.Type ?? "").toLowerCase();
    const status = tipo === "read" || tipo === "read-self" ? "message.read" : tipo === "" || tipo === "delivered" ? "message.delivered" : null;
    const telefone = telefoneDoJid(str(recibo.Chat)) ?? telefoneDoJid(str(recibo.SenderAlt));
    if (!status || ids.length === 0 || !telefone || recibo.IsGroup === true) {
      return { tipo: "ignorar", motivo: "recibo_sem_interesse" };
    }
    return {
      tipo: "eventos",
      payloads: ids.map((id) => ({
        event: status,
        account,
        statusAt: dataIso(recibo.Timestamp),
        message: { platform: "whatsapp", conversationId: telefone, platformMessageId: id },
      })),
    };
  }

  // ── Mensagem ─────────────────────────────────────────────────────────────
  const evento = acharObjeto(corpo, (o) => !!obj(o.Info) && (o.Message !== undefined || o.RawMessage !== undefined));
  if (!evento) return { tipo: "ignorar", motivo: "formato_nao_reconhecido" };
  const info = obj(evento.Info)!;
  if (info.IsGroup === true) return { tipo: "ignorar", motivo: "grupo" };

  const id = str(info.ID) ?? str(info.Id);
  const telefone = telefoneDoContato(info);
  if (!id || !telefone) return { tipo: "ignorar", motivo: "mensagem_sem_telefone" };

  const mensagem = obj(evento.Message) ?? obj(evento.RawMessage);
  // Áudio, imagem, vídeo e documento viram ANEXO com o ponteiro: o worker de
  // mídia baixa pelo servidor da instância, e o áudio segue para a transcrição
  // — é ela que o agente lê. Localização e contato não têm arquivo: ficam como
  // aviso do tipo, sem inventar conteúdo.
  const anexo = ponteiroDeMidia(mensagem);
  const midia = tipoDeMidia(mensagem);
  const texto = textoDaMensagem(mensagem) ?? (!anexo && midia ? `[${midia} recebido]` : null);
  if (!texto && !anexo) return { tipo: "ignorar", motivo: "mensagem_sem_conteudo" };

  const saida = info.IsFromMe === true;
  const nome = str(info.PushName);
  return {
    tipo: "eventos",
    payloads: [
      {
        event: saida ? "message.sent" : "message.received",
        account,
        message: {
          platform: "whatsapp",
          conversationId: telefone,
          platformMessageId: id,
          direction: saida ? "outgoing" : "incoming",
          text: texto,
          attachments: anexo ? [anexo] : [],
          sentAt: dataIso(info.Timestamp),
          ...(saida ? {} : { sender: { phoneNumber: `+${telefone}`, name: nome } }),
        },
        ...(saida ? { conversation: { participantId: telefone, participantName: null } } : {}),
      },
    ],
  };
}
