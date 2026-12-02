import { describe, expect, it } from "vitest";

import { escolherProvedorEChave } from "@/lib/ai/agents/basico/cerebro-padrao";
import { montarInstrucoes, validarRespostas } from "@/lib/ai/agents/basico/montar-instrucoes";
import { CHAVE_DA_INSTALACAO } from "@/app/app/ai/agents/[id]/_components/CredentialPicker";
import { versionCreateSchema } from "@/lib/ai/agents/validation";

/**
 * Modo básico: as respostas simples viram o prompt do agente, e o cérebro é
 * escolhido sem perguntar. O agente resultante é o mesmo do editor completo.
 */

const respostas = {
  nome: " MariA ",
  empresa: "Clínica Sorriso",
  descricao: "Clínica odontológica no Rio de Janeiro, seg a sex das 8h às 18h.",
  finalidade: "agendamento" as const,
  tom: "descontraido" as const,
  comportamento: "Pergunte o nome do cliente na primeira mensagem.",
};

describe("montador de instruções", () => {
  it("leva nome, empresa, descrição, papel, tom e orientações para o prompt", () => {
    const p = montarInstrucoes(respostas);
    expect(p).toContain("Você é MariA, assistente virtual da empresa Clínica Sorriso");
    expect(p).toContain("seg a sex das 8h às 18h");
    expect(p).toContain("AGENDAMENTO");
    expect(p).toContain("DESCONTRAÍDA");
    expect(p).toContain("Pergunte o nome do cliente");
  });

  it("sempre inclui as regras de áudio, imagem e transferência", () => {
    const p = montarInstrucoes({ ...respostas, comportamento: "" });
    expect(p).toMatch(/áudio.*transcritas/);
    expect(p).toMatch(/imagem.*diga que recebeu/);
    expect(p).toMatch(/transfira o atendimento/);
    expect(p).not.toContain("# Orientações da empresa");
  });

  it("é determinístico e cabe na versão do agente", () => {
    expect(montarInstrucoes(respostas)).toBe(montarInstrucoes(respostas));
    expect(versionCreateSchema.shape.system_prompt.safeParse(montarInstrucoes(respostas)).success).toBe(true);
  });

  it("aponta o primeiro campo que falta", () => {
    expect(validarRespostas(respostas)).toBeNull();
    expect(validarRespostas({ ...respostas, nome: "  " })).toBe("nome");
    expect(validarRespostas({ ...respostas, descricao: "" })).toBe("descricao");
  });
});

describe("cérebro padrão do modo básico", () => {
  const oferecidos = ["anthropic", "openai", "openrouter", "google"];
  const chave = (id: string, provider: string, validada = true) => ({
    id,
    provider,
    is_active: true,
    validated_at: validada ? "2026-12-01T00:00:00Z" : null,
  });

  it("prefere o provedor da organização quando há chave para ele", () => {
    expect(
      escolherProvedorEChave({
        provedorDaOrganizacao: "openai",
        chaves: [chave("a", "anthropic"), chave("o", "openai")],
        provedoresDaInstalacao: [],
        provedoresOferecidos: oferecidos,
      }),
    ).toEqual({ ok: true, provider: "openai", credentialId: "o" });
  });

  it("sem preferência, usa a primeira chave validada da organização", () => {
    expect(
      escolherProvedorEChave({
        chaves: [chave("x", "openai", false), chave("a", "anthropic")],
        provedoresDaInstalacao: [],
        provedoresOferecidos: oferecidos,
      }),
    ).toEqual({ ok: true, provider: "anthropic", credentialId: "a" });
  });

  it("cai na chave da instalação com o mesmo marcador do editor", () => {
    const r = escolherProvedorEChave({ chaves: [], provedoresDaInstalacao: ["anthropic"], provedoresOferecidos: oferecidos });
    expect(r).toEqual({ ok: true, provider: "anthropic", credentialId: CHAVE_DA_INSTALACAO });
  });

  it("sem chave nenhuma, recusa", () => {
    expect(
      escolherProvedorEChave({ chaves: [{ ...chave("a", "anthropic"), is_active: false }], provedoresDaInstalacao: [], provedoresOferecidos: oferecidos }),
    ).toEqual({ ok: false, motivo: "sem_chave" });
  });
});
