import { describe, expect, it } from "vitest";

import { referenciaDaInstancia } from "@/lib/channels/stevo/connect";
import { arquivoDaResposta, idDoEnvio, lerEstado, servidorValido } from "@/lib/channels/stevo/instancia";
import { lerPonteiroDeMidia, textoDaMensagem, traduzirEventoNativo } from "@/lib/channels/stevo/webhook-nativo";
import { parseZernioInbound } from "@/lib/channels/zernio/webhook";

/**
 * Conexão Stevo por instância (ID + servidor + API key). O formato exato do
 * envelope do webhook nativo não é documentado: os casos cobrem as formas
 * plausíveis do whatsmeow e provam que o que sai da tradução a ingestão aceita.
 */

const REF = "lcx@sm-urso.stevo.chat";

describe("servidor da instância", () => {
  it("aceita só https em *.stevo.chat e normaliza para a origem", () => {
    expect(servidorValido("sm-urso.stevo.chat")).toBe("https://sm-urso.stevo.chat");
    expect(servidorValido("https://sm-papagaio.stevo.chat/")).toBe("https://sm-papagaio.stevo.chat");
    expect(servidorValido("http://sm-urso.stevo.chat")).toBeNull();
    expect(servidorValido("https://evil.com")).toBeNull();
    expect(servidorValido("https://stevo.chat.evil.com")).toBeNull();
    expect(servidorValido("https://169.254.169.254")).toBeNull();
    expect(servidorValido("https://user:pw@sm-urso.stevo.chat")).toBeNull();
  });

  it("a referência junta nome e servidor (o nome sozinho repete entre contas)", () => {
    expect(referenciaDaInstancia(" lcx ", "https://sm-urso.stevo.chat")).toBe(REF);
  });

  it("lê o estado e o id do envio de formas diferentes de resposta", () => {
    expect(lerEstado({ data: { connected: true, jid: "5521997881252:7@s.whatsapp.net", pushName: "LCX" } })).toEqual({
      conectada: true,
      telefone: "5521997881252",
      nome: "LCX",
    });
    expect(lerEstado({ status: "open" }).conectada).toBe(true);
    expect(lerEstado({ status: "close" }).conectada).toBe(false);
    expect(idDoEnvio({ data: { Info: { ID: "3EB0AAA" } } })).toBe("3EB0AAA");
    expect(idDoEnvio({ messageId: "abc" })).toBe("abc");
    expect(idDoEnvio({ ok: true })).toBeNull();
  });
});

describe("webhook nativo → ingestão", () => {
  const info = {
    Chat: "5521997881252@s.whatsapp.net",
    Sender: "5521997881252@s.whatsapp.net",
    IsFromMe: false,
    IsGroup: false,
    ID: "3EB0TEXTO",
    PushName: "Maria",
    Timestamp: "2026-12-02T15:00:00Z",
  };

  for (const [nome, corpo] of [
    ["envelope wuzapi (type/event)", { type: "Message", event: { Info: info, Message: { conversation: "Oi!" } } }],
    ["envelope data", { event: "Message", data: { Info: info, Message: { conversation: "Oi!" } }, instanceId: "x" }],
    ["evento solto", { Info: info, Message: { conversation: "Oi!" } }],
  ] as const) {
    it(`mensagem recebida (${nome})`, () => {
      const t = traduzirEventoNativo(corpo, REF);
      if (t.tipo !== "eventos") throw new Error(t.motivo);
      expect(parseZernioInbound(t.payloads[0])).toMatchObject({
        direction: "inbound",
        kind: "message",
        externalId: "3EB0TEXTO",
        conversationId: "5521997881252",
        accountId: REF,
        text: "Oi!",
        identity: { phone: "+5521997881252", displayName: "Maria" },
      });
    });
  }

  it("mensagem enviada pelo celular vira saída com o cliente como contato", () => {
    const t = traduzirEventoNativo(
      { type: "Message", event: { Info: { ...info, IsFromMe: true, ID: "3EB0SAIDA" }, Message: { extendedTextMessage: { text: "Já te respondo" } } } },
      REF,
    );
    if (t.tipo !== "eventos") throw new Error(t.motivo);
    expect(parseZernioInbound(t.payloads[0])).toMatchObject({ direction: "outbound", status: "sent", identity: { phone: "+5521997881252" } });
  });

  it("chat @lid usa o telefone alternativo; sem ele, ignora", () => {
    const lid = { ...info, Chat: "123456789012345@lid", Sender: "123456789012345@lid", SenderAlt: "5521997881252@s.whatsapp.net" };
    const t = traduzirEventoNativo({ type: "Message", event: { Info: lid, Message: { conversation: "Oi" } } }, REF);
    expect(t.tipo).toBe("eventos");
    const semAlt = { ...lid, SenderAlt: undefined };
    expect(traduzirEventoNativo({ type: "Message", event: { Info: semAlt, Message: { conversation: "Oi" } } }, REF).tipo).toBe("ignorar");
  });

  it("áudio vira anexo com ponteiro que o worker de mídia sabe baixar", () => {
    const audio = { mimetype: "audio/ogg; codecs=opus", seconds: 4, mediaKey: "abc", directPath: "/v/t62" };
    const t = traduzirEventoNativo({ event: { Info: info, Message: { audioMessage: audio } } }, REF);
    if (t.tipo !== "eventos") throw new Error(t.motivo);
    const lida = parseZernioInbound(t.payloads[0]);
    expect(lida?.attachments).toHaveLength(1);
    expect(lida?.attachments[0]!.type).toBe("audio");
    expect(lerPonteiroDeMidia(lida!.attachments[0]!.url)).toEqual({ audioMessage: audio });
    expect(textoDaMensagem({ imageMessage: { caption: "foto do dente" } })).toBe("foto do dente");
  });

  it("localização (sem arquivo) aparece como aviso do tipo", () => {
    const t = traduzirEventoNativo({ event: { Info: info, Message: { locationMessage: { degreesLatitude: 1 } } } }, REF);
    if (t.tipo !== "eventos") throw new Error(t.motivo);
    expect((t.payloads[0] as { message: { text: string } }).message.text).toBe("[localização recebido]");
  });

  it("lê o arquivo da resposta do download em base64 cru ou data URI", () => {
    const b64 = Buffer.from("conteudo-de-audio-ogg").toString("base64");
    expect(arquivoDaResposta({ data: `data:audio/ogg;base64,${b64}` })).toMatchObject({ mime: "audio/ogg" });
    expect(arquivoDaResposta({ base64: b64, mimetype: "audio/ogg" })?.buffer.toString()).toBe("conteudo-de-audio-ogg");
    expect(arquivoDaResposta({ ok: true })).toBeNull();
  });

  it("recibo de leitura vira um desfecho por mensagem; grupo e lixo são ignorados", () => {
    const t = traduzirEventoNativo(
      { type: "ReadReceipt", event: { Chat: "5521997881252@s.whatsapp.net", MessageIDs: ["A1", "A2"], Type: "read" } },
      REF,
    );
    if (t.tipo !== "eventos") throw new Error(t.motivo);
    expect(t.payloads.map((p) => parseZernioInbound(p))).toMatchObject([
      { kind: "status", status: "read", externalId: "A1" },
      { kind: "status", status: "read", externalId: "A2" },
    ]);
    expect(traduzirEventoNativo({ event: { Info: { ...info, IsGroup: true }, Message: { conversation: "x" } } }, REF).tipo).toBe("ignorar");
    expect(traduzirEventoNativo({ qualquer: "coisa" }, REF)).toEqual({ tipo: "ignorar", motivo: "formato_nao_reconhecido" });
  });
});
