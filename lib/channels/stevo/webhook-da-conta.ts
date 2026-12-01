/**
 * O webhook DE CONTA da Stevo: UM endpoint recebe os eventos de TODAS as
 * instâncias da conta, num envelope único e assinado.
 *
 * ─── Por que de conta, e não um por instância ──────────────────────────────
 *
 * O webhook por instância da Stevo (`setWebhook`) chega no formato nativo do
 * motor e SEM assinatura — aceitar aquilo seria abrir uma rota pública que
 * escreve no banco de quem souber a URL. O de conta é assinado (HMAC-SHA256),
 * deduplicável por `event_id`, reentregue por ~21 h e tem histórico. A conta
 * aceita até 10 webhooks; a instalação usa UM, e roteia pelo `instance.id` de
 * cada evento (`../entrada-da-instalacao.ts`).
 *
 * ─── O segredo ──────────────────────────────────────────────────────────────
 *
 * A Stevo GERA o `whsec_…` ao criar o webhook e o devolve UMA vez. Ele é
 * guardado cifrado em `platform_config`, fora da tela. Se ele se perder, o
 * caminho é apagar o webhook no painel da Stevo e conectar de novo: um webhook
 * cujo segredo ninguém tem recusaria toda entrega.
 */
import { logger } from "@/lib/logger";
import { gravarPelaTela, gravarSeAusente, valorDaInstalacao } from "@/lib/instalacao/config";

import { stevoRequest, StevoApiError } from "./client";
import { EVENTOS_DO_WEBHOOK_STEVO } from "./webhook";

export const CHAVE_DO_SEGREDO_STEVO = "STEVO_WEBHOOK_SECRET";
export const CHAVE_DO_ID_STEVO = "STEVO_WEBHOOK_ID";

/** Onde a Stevo entrega. É a MESMA entrada única da instalação: quem roteia é o corpo assinado. */
export const CAMINHO_DA_ENTRADA_STEVO = "/api/v1/webhooks/canal-da-instalacao";

export async function segredoDoWebhookStevo(): Promise<string | null> {
  return (await valorDaInstalacao(CHAVE_DO_SEGREDO_STEVO)).valor;
}

interface WebhookDaConta {
  id: string;
  url: string;
  active?: boolean;
}

/**
 * Garante que a conta Stevo entrega nesta instalação. Idempotente: com o
 * segredo e o id já guardados e o webhook ainda existente, não faz nada.
 *
 * LANÇA quando a Stevo recusa — quem chama (a conexão) mostra o motivo ao
 * operador em vez de gravar um canal que nunca recebe mensagem.
 */
export async function garantirWebhookDaConta(baseUrlPublica: string): Promise<void> {
  const url = `${baseUrlPublica.replace(/\/+$/, "")}${CAMINHO_DA_ENTRADA_STEVO}`;
  if (!url.startsWith("https://")) {
    throw new Error("A Stevo só entrega em endereço https:// público. Publique a instalação com HTTPS antes de conectar.");
  }

  const segredo = await segredoDoWebhookStevo();
  const idGravado = (await valorDaInstalacao(CHAVE_DO_ID_STEVO)).valor;

  if (segredo && idGravado) {
    try {
      const atual = await stevoRequest<WebhookDaConta>("GET", `/v1/webhooks/${encodeURIComponent(idGravado)}`);
      if (atual?.url !== url || atual.active === false) {
        await stevoRequest("PATCH", `/v1/webhooks/${encodeURIComponent(idGravado)}`, {
          url,
          active: true,
          events: [...EVENTOS_DO_WEBHOOK_STEVO],
        });
      }
      return;
    } catch (err) {
      // 404 = apagaram no painel. Qualquer outro erro sobe: não dá para saber.
      if (!(err instanceof StevoApiError && err.status === 404)) throw err;
      logger.warn("[stevo] webhook de conta sumiu no painel; criando outro");
    }
  }

  const criado = await stevoRequest<{ id: string; secret: string }>("POST", "/v1/webhooks", {
    url,
    events: [...EVENTOS_DO_WEBHOOK_STEVO],
    description: "CRM (entrada da instalação)",
    max_in_flight: 16,
  });
  if (!criado?.id || !criado.secret) throw new Error("A Stevo criou o webhook mas não devolveu o segredo.");

  // O segredo novo SUBSTITUI o anterior: o webhook velho (se existia) foi apagado
  // ou não é mais desta instalação. `gravarPelaTela` sobrescreve; `gravarSeAusente`
  // só serve para o primeiro.
  const r1 = segredo
    ? await gravarPelaTela(CHAVE_DO_SEGREDO_STEVO, criado.secret, { ehSegredo: true, ator: null })
    : (await gravarSeAusente(CHAVE_DO_SEGREDO_STEVO, criado.secret, { ehSegredo: true }))
      ? { ok: true as const }
      : { ok: false as const, motivo: "sem_chave_de_cifra" as const, detalhe: "" };
  if (!r1.ok) throw new Error("O segredo do webhook da Stevo não foi gravado (cifra indisponível?).");

  const r2 = await gravarPelaTela(CHAVE_DO_ID_STEVO, criado.id, { ehSegredo: false, ator: null });
  if (!r2.ok) logger.warn("[stevo] id do webhook de conta não gravado", { motivo: r2.motivo });
}
