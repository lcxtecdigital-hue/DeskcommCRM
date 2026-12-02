"use client";
/**
 * Assistente do MODO BÁSICO: 4 passos curtos e o agente sai publicado.
 *
 * Não grava nada por conta própria: monta o MESMO formulário que o editor
 * completo usaria (`buildState` com os padrões de agente novo), troca só os
 * campos que o básico pergunta, e chama as MESMAS Actions de criar e publicar.
 * Por isso o agente criado aqui abre normalmente no modo avançado.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import type { SelectableChannel } from "@/lib/channels/selectable";
import { agentMcpCreateSchema, type Provider } from "@/lib/ai/agents/validation";
import {
  LIMITES,
  montarInstrucoes,
  validarRespostas,
  type Finalidade,
  type Tom,
} from "@/lib/ai/agents/basico/montar-instrucoes";
import { CODIGO_NOME_DE_AGENTE_EM_USO, NOME_DE_AGENTE_EM_USO } from "@/lib/ai/agents/nome-repetido";

import { buildState, toVersionPayload } from "../../[id]/_components/AgentForm";
import { createMcpAgentAction, publishAgentAction } from "../../[id]/_actions";

export type CerebroDoBasico =
  | { ok: true; provider: string; credentialId: string; model: string }
  | { ok: false; motivo: "sem_chave" | "sem_modelo" };

interface Props {
  cerebro: CerebroDoBasico;
  canais: SelectableChannel[];
}

const TOTAL_DE_PASSOS = 4;

export function AssistenteBasico({ cerebro, canais }: Props) {
  const t = useT();
  const router = useRouter();
  const [passo, setPasso] = React.useState(1);
  const [nome, setNome] = React.useState("");
  const [empresa, setEmpresa] = React.useState("");
  const [descricao, setDescricao] = React.useState("");
  const [finalidade, setFinalidade] = React.useState<Finalidade>("atendimento");
  const [tom, setTom] = React.useState<Tom>("normal");
  const [comportamento, setComportamento] = React.useState("");
  const [canalId, setCanalId] = React.useState(canais.length === 1 ? canais[0]!.id : "");
  const [enviando, setEnviando] = React.useState(false);
  const [erroNoNome, setErroNoNome] = React.useState<string | null>(null);

  const finalidades: Array<{ id: Finalidade; titulo: string; ajuda: string }> = [
    { id: "atendimento", titulo: t("Atendimento"), ajuda: t("Tira dúvidas e resolve o que o cliente precisa.") },
    { id: "vendas", titulo: t("Vendas"), ajuda: t("Entende a necessidade e conduz para a compra.") },
    { id: "agendamento", titulo: t("Agendamento"), ajuda: t("Coleta os dados e encaminha o horário.") },
  ];
  const tons: Array<{ id: Tom; titulo: string }> = [
    { id: "formal", titulo: t("Formal") },
    { id: "normal", titulo: t("Normal") },
    { id: "descontraido", titulo: t("Descontraído") },
  ];

  if (!cerebro.ok) {
    return (
      <Card className="mx-auto w-full max-w-xl space-y-3 p-6">
        <h2 className="text-lg font-semibold">{t("Falta a chave de IA")}</h2>
        <p className="text-sm text-muted-foreground">
          {cerebro.motivo === "sem_chave"
            ? t("Para criar um agente, cadastre antes a chave de um provedor de IA (Anthropic, OpenAI ou OpenRouter).")
            : t("A chave está cadastrada, mas a lista de modelos desse provedor ainda não foi carregada. Use o modo avançado para escolher o modelo.")}
        </p>
        <div className="flex gap-2">
          <Link href="/app/ai/credentials">
            <Button>{t("Cadastrar chave de IA")}</Button>
          </Link>
          <Link href="/app/ai/agents/new">
            <Button variant="outline">{t("Modo avançado")}</Button>
          </Link>
        </div>
      </Card>
    );
  }
  const cerebroOk = cerebro;

  const podeAvancar =
    (passo === 1 && nome.trim().length > 0) ||
    (passo === 2 && empresa.trim().length > 0 && descricao.trim().length > 0) ||
    passo === 3 ||
    (passo === 4 && canalId !== "");

  async function criarEPublicar() {
    const respostas = { nome, empresa, descricao, finalidade, tom, comportamento };
    const faltando = validarRespostas(respostas);
    if (faltando) {
      toast.error(t("Preencha todos os passos antes de publicar."));
      return;
    }
    setEnviando(true);
    try {
      // Os padrões de um agente novo do editor completo, com o que o básico perguntou por cima.
      const base = buildState({ version: null, t });
      const form = {
        ...base,
        name: nome.trim(),
        description: empresa.trim(),
        provider: cerebroOk.provider as Provider,
        model: cerebroOk.model,
        credential_id: cerebroOk.credentialId,
        channel_session_id: canalId,
        system_prompt: montarInstrucoes(respostas),
        // Imagem: o agente só diz que recebeu (não paga visão por foto).
        image_vision_enabled: false,
        // Respostas longas saem em mensagens menores, como no WhatsApp.
        split_messages: true,
      };
      const payload = {
        name: form.name,
        description: form.description,
        priority: 0,
        version: toVersionPayload(form),
      };
      const validado = agentMcpCreateSchema.safeParse(payload);
      if (!validado.success) {
        toast.error(t("Validação falhou."));
        return;
      }
      const criado = await createMcpAgentAction(validado.data);
      if (!criado.ok) {
        if (criado.error === CODIGO_NOME_DE_AGENTE_EM_USO) {
          setErroNoNome(t(NOME_DE_AGENTE_EM_USO));
          setPasso(1);
          return;
        }
        toast.error(criado.message ?? `${t("Erro")}: ${criado.error}`);
        return;
      }
      const { agent_id, version_id } = criado.data!;
      const publicado = await publishAgentAction(agent_id, version_id);
      if (!publicado.ok) {
        toast.error(t("O agente foi criado como rascunho, mas não pôde ser publicado. Confira os detalhes na próxima tela."));
        router.push(`/app/ai/agents/${agent_id}`);
        return;
      }
      toast.success(t("Agente criado e publicado."));
      router.push(`/app/ai/agents/${agent_id}`);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">{t("Criar agente básico")}</h1>
        <span className="text-xs text-muted-foreground" data-testid="passo-do-basico">
          {passo}/{TOTAL_DE_PASSOS}
        </span>
      </div>

      <Card className="space-y-4 p-6">
        {passo === 1 && (
          <div className="space-y-2">
            <Label htmlFor="basico-nome">{t("Qual o nome do seu agente?")}</Label>
            <p className="text-xs text-muted-foreground">{t("É o nome que ele usa para se apresentar ao cliente.")}</p>
            <Input
              id="basico-nome"
              autoFocus
              maxLength={LIMITES.nome}
              value={nome}
              onChange={(e) => {
                setNome(e.target.value);
                setErroNoNome(null);
              }}
            />
            {erroNoNome && <p className="text-xs text-destructive">{erroNoNome}</p>}
          </div>
        )}

        {passo === 2 && (
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="basico-empresa">{t("Onde ele vai trabalhar?")}</Label>
              <p className="text-xs text-muted-foreground">{t("O nome da empresa que ele representa.")}</p>
              <Input
                id="basico-empresa"
                autoFocus
                maxLength={LIMITES.empresa}
                value={empresa}
                onChange={(e) => setEmpresa(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="basico-descricao">{t("Descreva a empresa")}</Label>
              <p className="text-xs text-muted-foreground">
                {t("O que faz, onde fica, horários, serviços principais. Escreva como explicaria a um funcionário novo.")}
              </p>
              <Textarea
                id="basico-descricao"
                rows={5}
                maxLength={LIMITES.descricao}
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
              />
              <p className="text-right text-xs text-muted-foreground">
                {descricao.length}/{LIMITES.descricao}
              </p>
            </div>
          </div>
        )}

        {passo === 3 && (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>{t("Qual a função dele?")}</Label>
              <div className="grid gap-2 sm:grid-cols-3">
                {finalidades.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={finalidade === f.id}
                    onClick={() => setFinalidade(f.id)}
                    className={`rounded-md border p-3 text-left text-sm transition ${
                      finalidade === f.id ? "border-primary bg-primary/10" : "hover:bg-muted"
                    }`}
                  >
                    <span className="block font-medium">{f.titulo}</span>
                    <span className="block text-xs text-muted-foreground">{f.ajuda}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label>{t("Jeito de falar")}</Label>
              <div className="grid grid-cols-3 gap-2">
                {tons.map((o) => (
                  <Button
                    key={o.id}
                    type="button"
                    variant={tom === o.id ? "default" : "outline"}
                    aria-pressed={tom === o.id}
                    onClick={() => setTom(o.id)}
                  >
                    {o.titulo}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="basico-comportamento">{t("Como o agente deve se comportar (opcional)")}</Label>
              <p className="text-xs text-muted-foreground">
                {t("Ex.: na primeira mensagem pergunte o nome do cliente; não fale de preços, peça para agendar uma avaliação.")}
              </p>
              <Textarea
                id="basico-comportamento"
                rows={5}
                maxLength={LIMITES.comportamento}
                value={comportamento}
                onChange={(e) => setComportamento(e.target.value)}
              />
            </div>
          </div>
        )}

        {passo === 4 && (
          <div className="space-y-2">
            <Label>{t("Por qual WhatsApp ele vai atender?")}</Label>
            {canais.length === 0 ? (
              <div className="space-y-2 text-sm">
                <p className="text-muted-foreground">
                  {t("Nenhum WhatsApp conectado ainda. Conecte a instância e volte para publicar.")}
                </p>
                <Link href="/app/connections" className="text-primary underline">
                  {t("Conectar WhatsApp")}
                </Link>
              </div>
            ) : (
              <div className="space-y-2">
                {canais.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={canalId === c.id}
                    onClick={() => setCanalId(c.id)}
                    className={`flex w-full items-center justify-between rounded-md border p-3 text-left text-sm transition ${
                      canalId === c.id ? "border-primary bg-primary/10" : "hover:bg-muted"
                    }`}
                  >
                    <span className="font-medium">{c.display_name}</span>
                    <span className="text-xs text-muted-foreground">{c.phone_number ?? ""}</span>
                  </button>
                ))}
              </div>
            )}
            <p className="pt-2 text-xs text-muted-foreground">
              {t("Áudios do cliente são transcritos e respondidos por texto. Fotos: o agente avisa que recebeu.")}
            </p>
          </div>
        )}
      </Card>

      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          disabled={passo === 1 || enviando}
          onClick={() => setPasso((p) => Math.max(1, p - 1))}
        >
          {t("Voltar")}
        </Button>
        {passo < TOTAL_DE_PASSOS ? (
          <Button type="button" disabled={!podeAvancar} onClick={() => setPasso((p) => p + 1)}>
            {t("Continuar")}
          </Button>
        ) : (
          <Button type="button" disabled={!podeAvancar || enviando} onClick={criarEPublicar}>
            {enviando ? t("Publicando…") : t("Criar e publicar")}
          </Button>
        )}
      </div>

      <p className="text-center text-xs text-muted-foreground">
        {t("Quer configurar tudo em detalhe?")}{" "}
        <Link href="/app/ai/agents/new" className="underline">
          {t("Usar o modo avançado")}
        </Link>
      </p>
    </div>
  );
}
