import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { stevoAdapter } from "@/lib/channels/adapters/stevo";
import { capabilitiesOf, PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import {
  ehEnvelopeStevo,
  instanciaDoEventoStevo,
  telefoneDoJid,
  traduzirEventoStevo,
  verifyStevoSignature,
} from "@/lib/channels/stevo/webhook";
import { idDaInstanciaColada } from "@/lib/channels/stevo/connect";
import { parseZernioInbound } from "@/lib/channels/zernio/webhook";

/**
 * O canal Stevo entra pela ingestão do canal intermediado depois de TRADUZIDO.
 * Estes casos provam as duas pontas: a tradução diz o que o envelope documentado
 * diz, e o parser da ingestão aceita o que a tradução produz — senão a mensagem
 * do cliente sumiria com um 200 `evento_sem_interesse`.
 */

const INSTANCIA = "94c09eed-afa1-48d9-a162-af6879384423";
const SEGREDO = "whsec_teste_0123456789abcdef";

function envelope(type: string, data: Record<string, unknown>) {
  return {
    event_id: "evt_01J",
    type,
    attempt: 1,
    created_at: "2026-12-01T12:00:00.000Z",
    account_id: "conta",
    instance: { id: INSTANCIA, external_ref: null, metadata: {}, engine: "smv2" },
    data,
  };
}

function assinar(corpo: string, ts: string, segredo = SEGREDO): string {
  return `sha256=${createHmac("sha256", segredo).update(`${ts}.${corpo}`).digest("hex")}`;
}

describe("assinatura do webhook de conta", () => {
  const corpo = JSON.stringify(envelope("message.received", { message_id: "3EB0" }));
  const agora = 1_800_000_000;
  const ts = String(agora);

  it("aceita a assinatura certa dentro da janela", () => {
    expect(verifyStevoSignature(corpo, assinar(corpo, ts), ts, SEGREDO, agora)).toBe(true);
  });
  it("recusa segredo errado, corpo alterado e cabeçalho ausente", () => {
    expect(verifyStevoSignature(corpo, assinar(corpo, ts, "outro_segredo_qualquer"), ts, SEGREDO, agora)).toBe(false);
    expect(verifyStevoSignature(corpo + " ", assinar(corpo, ts), ts, SEGREDO, agora)).toBe(false);
    expect(verifyStevoSignature(corpo, null, ts, SEGREDO, agora)).toBe(false);
    expect(verifyStevoSignature(corpo, "sha256=zz", ts, SEGREDO, agora)).toBe(false);
  });
  it("recusa replay fora da janela de 5 minutos", () => {
    expect(verifyStevoSignature(corpo, assinar(corpo, ts), ts, SEGREDO, agora + 301)).toBe(false);
  });
});

describe("leitura do envelope", () => {
  it("acha a instância e reconhece o formato", () => {
    const corpo = JSON.stringify(envelope("message.received", {}));
    expect(instanciaDoEventoStevo(corpo)).toBe(INSTANCIA);
    expect(ehEnvelopeStevo(corpo)).toBe(true);
    expect(ehEnvelopeStevo(JSON.stringify({ event: "message.received" }))).toBe(false);
  });

  it("JID vira telefone; grupo e @lid não", () => {
    expect(telefoneDoJid("5511999999999")).toBe("5511999999999");
    expect(telefoneDoJid("5511999999999@s.whatsapp.net")).toBe("5511999999999");
    expect(telefoneDoJid("5511999999999:12@s.whatsapp.net")).toBe("5511999999999");
    expect(telefoneDoJid("120363000000@g.us")).toBeNull();
    expect(telefoneDoJid("123456789012345@lid")).toBeNull();
  });

  it("aceita o id puro ou o link do painel", () => {
    expect(idDaInstanciaColada(`https://stevo.chat/instancias/${INSTANCIA}`)).toBe(INSTANCIA);
    expect(idDaInstanciaColada(INSTANCIA.toUpperCase())).toBe(INSTANCIA);
    expect(idDaInstanciaColada("não é id")).toBeNull();
  });
});

describe("tradução para a ingestão", () => {
  it("mensagem recebida → evento que a ingestão aceita, com o cliente como contato", () => {
    const t = traduzirEventoStevo(
      envelope("message.received", {
        message_id: "3EB0ABC",
        chat: "5521997881252@s.whatsapp.net",
        from: "5521997881252@s.whatsapp.net",
        from_me: false,
        is_group: false,
        push_name: "Maria",
        timestamp: "2026-12-01T12:00:00Z",
        type: "text",
        text: "Olá!",
        media: null,
      }),
    );
    expect(t.tipo).toBe("eventos");
    if (t.tipo !== "eventos") return;
    const lida = parseZernioInbound(t.payloads[0]);
    expect(lida).toMatchObject({
      direction: "inbound",
      kind: "message",
      externalId: "3EB0ABC",
      conversationId: "5521997881252",
      accountId: INSTANCIA,
      text: "Olá!",
      identity: { phone: "+5521997881252", displayName: "Maria" },
    });
  });

  it("mensagem enviada pelo celular → saída, com o CLIENTE (não nós) como contato", () => {
    const t = traduzirEventoStevo(
      envelope("message.sent", {
        message_id: "3EB0DEF",
        chat: "5521997881252",
        from: "5521000000000",
        to: "5521997881252",
        from_me: true,
        is_group: false,
        type: "image",
        text: null,
        media: { url: "https://cdn.exemplo.com/a.jpg", mimetype: "image/jpeg", voice_note: false },
      }),
    );
    if (t.tipo !== "eventos") throw new Error("devia traduzir");
    const lida = parseZernioInbound(t.payloads[0]);
    expect(lida).toMatchObject({
      direction: "outbound",
      status: "sent",
      identity: { phone: "+5521997881252" },
      attachments: [{ type: "image", url: "https://cdn.exemplo.com/a.jpg" }],
    });
  });

  it("recibo com vários ids → um evento de desfecho por mensagem", () => {
    const t = traduzirEventoStevo(
      envelope("message.read", { message_ids: ["A1", "A2"], chat: "5521997881252", is_group: false }),
    );
    if (t.tipo !== "eventos") throw new Error("devia traduzir");
    expect(t.payloads.map((p) => parseZernioInbound(p))).toMatchObject([
      { kind: "status", status: "read", externalId: "A1" },
      { kind: "status", status: "read", externalId: "A2" },
    ]);
  });

  it("grupo, @lid e evento sem interesse são ignorados (200, nada gravado)", () => {
    expect(traduzirEventoStevo(envelope("message.received", { message_id: "x", chat: "1@g.us", is_group: true })))
      .toEqual({ tipo: "ignorar", motivo: "grupo" });
    expect(traduzirEventoStevo(envelope("message.received", { message_id: "x", chat: "1234567890@lid" })).tipo)
      .toBe("ignorar");
    expect(traduzirEventoStevo(envelope("instance.qr.updated", { qr_code_image: "data:" })).tipo).toBe("ignorar");
  });
});

describe("o canal no seam", () => {
  it("é canal de telefone com o perfil conservador do QR", () => {
    expect(PROVIDERS_DE_TELEFONE).toContain("stevo");
    expect(capabilitiesOf("stevo")).toMatchObject({ banRisk: true, requiresTemplates: false, groups: "none" });
  });

  it("endereça por telefone em dígitos e recusa grupo", () => {
    const base = { isGroup: false, groupChatId: null, waIdentity: null };
    expect(stevoAdapter.resolveRecipient({ ...base, phoneNumber: "+55 (21) 99788-1252" })).toBe("5521997881252");
    expect(stevoAdapter.resolveRecipient({ ...base, isGroup: true, phoneNumber: "+5521997881252" })).toBeNull();
    expect(stevoAdapter.resolveRecipient({ ...base, phoneNumber: null, waIdentity: "lid:123" })).toBeNull();
  });
});
