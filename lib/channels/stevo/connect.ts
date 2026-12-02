/**
 * Conexão de uma instância Stevo a uma organização — do lado de dentro do seam.
 *
 * A rota e a tela não podem nomear o provider nem as colunas dele (invariante 1
 * de `docs/doctrine/restricao-de-canal.md`, vigiado por `lint:channels`); elas
 * falam em "instância hospedada" e "id da instância". A leitura, a escrita e o
 * registro do webhook moram aqui.
 *
 * ─── O gesto ─────────────────────────────────────────────────────────────────
 *
 *   1. confere a instância na API de Gestão (existe, é desta conta, é SM v2);
 *   2. recusa se ela já atende outra conexão ativa (de qualquer organização);
 *   3. garante o webhook de conta apontando para esta instalação;
 *   4. só então grava a sessão.
 *
 * A ordem é a do robô (`../bot/connect.ts`) e pelo mesmo motivo: a tela verde
 * com o cliente sem resposta é o pior desfecho; recusar antes de gravar mostra
 * ao operador o erro real.
 *
 * Toda consulta leva `organization_id` À MÃO: o client é de service role e
 * ignora a RLS.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { CHANNEL_PROVIDER_STEVO } from "../capabilities";
import { reactivateChannelSession } from "../reactivate";
import { buscarInstancia, credenciaisStevo, StevoApiError, type StevoInstancia } from "./client";
import { garantirWebhookDaConta } from "./webhook-da-conta";
import { estadoDaInstancia, registrarWebhookNativo, servidorValido, StevoServidorError } from "./instancia";

/** Como o canal se chama PARA O USUÁRIO (a tela não pode escrever a marca). */
export const ROTULO_DO_CANAL_HOSPEDADO = "Stevo";

/** Mesmo valor com nome neutro, para quem mora fora de `lib/channels/`. */
export const PROVIDER_DO_CANAL_HOSPEDADO = CHANNEL_PROVIDER_STEVO;

/** UUID da instância como o painel da Stevo mostra (`/instancias/<uuid>`). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O canal está disponível nesta instalação? (chave de conta configurada) */
export async function canalHospedadoConfigurado(): Promise<boolean> {
  return (await credenciaisStevo()) !== null;
}

/** Aceita o id puro ou o link colado do painel (`https://stevo.chat/instancias/<uuid>`). */
export function idDaInstanciaColada(entrada: string): string | null {
  const achado = entrada.trim().match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  return achado && UUID.test(achado) ? achado.toLowerCase() : null;
}

export interface SessaoHospedada {
  id: string;
  instanceId: string | null;
  displayName: string | null;
  phoneNumber: string | null;
  status: string | null;
  archivedAt: string | null;
  webhookPathToken: string | null;
  porInstancia: boolean;
}

const COLUNAS =
  "id, stevo_instance_id, stevo_server_url, display_name, phone_number, status, archived_at, webhook_path_token";

function toSessao(row: Record<string, unknown>): SessaoHospedada {
  return {
    id: row.id as string,
    instanceId: (row.stevo_instance_id as string) ?? null,
    displayName: (row.display_name as string) ?? null,
    phoneNumber: (row.phone_number as string) ?? null,
    status: (row.status as string) ?? null,
    archivedAt: (row.archived_at as string) ?? null,
    webhookPathToken: (row.webhook_path_token as string) ?? null,
    porInstancia: !!row.stevo_server_url,
  };
}

/** As conexões deste canal na organização, ativas primeiro. LANÇA se a consulta falhar. */
export async function listarSessoesHospedadas(
  admin: SupabaseClient,
  organizationId: string,
): Promise<SessaoHospedada[]> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select(COLUNAS)
    .eq("organization_id", organizationId)
    .eq("provider", CHANNEL_PROVIDER_STEVO)
    .order("archived_at", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: false });
  if (error) throw new Error(`stevo_session_lookup_failed: ${error.message}`);
  return ((data as Record<string, unknown>[] | null) ?? []).map(toSessao);
}

/**
 * A instância já atende por uma conexão ATIVA — desta ou de outra organização?
 * Sem filtro de organização de propósito (é o ponto da pergunta); só o id e a
 * organização da linha saem daqui. LANÇA quando a consulta falha.
 */
export async function instanciaEmUso(
  admin: SupabaseClient,
  instanceId: string,
): Promise<{ id: string; organization_id: string } | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, organization_id")
    .eq("provider", CHANNEL_PROVIDER_STEVO)
    .eq("stevo_instance_id", instanceId)
    .is("archived_at", null)
    .limit(1);
  if (error) throw new Error(`stevo_instance_lookup_failed: ${error.message}`);
  return ((data as { id: string; organization_id: string }[] | null) ?? [])[0] ?? null;
}

export type DesfechoDaConexaoHospedada =
  | { ok: true; channelSessionId: string; instancia: StevoInstancia }
  | { ok: false; reason: string; status: number };

export async function conectarInstanciaHospedada(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    instanceId: string;
    baseUrlPublica: string;
    userId: string;
    requestId: string;
  },
): Promise<DesfechoDaConexaoHospedada> {
  if (!(await canalHospedadoConfigurado())) {
    return { ok: false, reason: "A chave da Stevo (STEVO_API_KEY) não está configurada nesta instalação.", status: 422 };
  }

  let instancia: StevoInstancia;
  try {
    instancia = await buscarInstancia(input.instanceId);
  } catch (err) {
    if (err instanceof StevoApiError && err.status === 404) {
      return { ok: false, reason: "A Stevo não achou esta instância na conta da chave configurada.", status: 422 };
    }
    if (err instanceof StevoApiError && (err.status === 401 || err.status === 403)) {
      return { ok: false, reason: "A Stevo recusou a chave configurada (sem permissão para instâncias).", status: 422 };
    }
    return { ok: false, reason: "Não foi possível falar com a Stevo. Tente de novo.", status: 502 };
  }
  if (instancia.is_official_api) {
    return {
      ok: false,
      reason: "Esta instância é da API Oficial. Conecte números oficiais pela aba \"API Oficial (Meta)\".",
      status: 422,
    };
  }

  // A mesma instância em duas conexões ativas entregaria a conversa de um
  // cliente na caixa de entrada de outro. O índice único protege a gravação;
  // perguntar antes evita mexer no webhook à toa.
  let outra: { id: string; organization_id: string } | null;
  try {
    outra = await instanciaEmUso(admin, instancia.id);
  } catch {
    return { ok: false, reason: "Não foi possível conferir a instância agora.", status: 503 };
  }
  if (outra && outra.organization_id !== input.organizationId) {
    return { ok: false, reason: "Esta instância já está conectada em outra empresa.", status: 409 };
  }
  if (outra) return { ok: true, channelSessionId: outra.id, instancia };

  try {
    await garantirWebhookDaConta(input.baseUrlPublica);
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : "";
    return { ok: false, reason: `Não foi possível registrar o webhook na Stevo. ${detalhe}`.trim(), status: 502 };
  }

  // `webhook_secret_encrypted` é NOT NULL na tabela, mas este canal autentica
  // pelo segredo DA CONTA (platform_config), não por um por sessão. Grava-se um
  // valor aleatório que ninguém usa — nunca um vazio que pareça "sem segredo".
  const segredoInerte = await encryptWebhookSecret(admin, randomBytes(32).toString("hex"));
  if (!segredoInerte) return { ok: false, reason: "Cifra indisponível nesta instalação.", status: 422 };

  const linha = {
    organization_id: input.organizationId,
    provider: CHANNEL_PROVIDER_STEVO,
    stevo_instance_id: instancia.id,
    webhook_secret_encrypted: segredoInerte,
    display_name: instancia.name ?? instancia.profile_name ?? ROTULO_DO_CANAL_HOSPEDADO,
    phone_number: instancia.phone_number ? `+${instancia.phone_number.replace(/\D/g, "")}` : null,
    status: instancia.connected ? "WORKING" : "SCAN_QR_CODE",
  };

  // Reconectar a mesma instância numa conexão arquivada da organização a traz de volta.
  const arquivada = (await listarSessoesHospedadas(admin, input.organizationId)).find(
    (s) => s.instanceId === instancia.id && s.archivedAt,
  );
  if (arquivada) {
    const r = await reactivateChannelSession(
      admin,
      { organizationId: input.organizationId, channelSessionId: arquivada.id, archivedAt: arquivada.archivedAt },
      linha,
      {
        userId: input.userId,
        requestId: input.requestId,
        metadata: { provider: CHANNEL_PROVIDER_STEVO, stevo_instance_id: instancia.id },
      },
    );
    if (r.error) return { ok: false, reason: r.error.message ?? "Não foi possível reativar a conexão.", status: 500 };
    return { ok: true, channelSessionId: arquivada.id, instancia };
  }

  const { data, error } = await admin
    .from("channel_sessions")
    .insert({ ...linha, created_by: input.userId, metadata: metadataInicialDoCanal() })
    .select("id")
    .maybeSingle();
  const id = (data as { id: string } | null)?.id;
  if (error || !id) return { ok: false, reason: error?.message ?? "Não foi possível gravar a conexão.", status: 500 };
  return { ok: true, channelSessionId: id, instancia };
}

// ─────────────────────────────────────────────────────────────────────────────
// Conexão POR INSTÂNCIA: ID + servidor + API key, como o painel da Stevo mostra
// em "Dados para integração". Não depende da chave de conta nem de a instância
// estar na mesma conta Stevo das outras — cada cliente pode ter a sua.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A identidade da instância neste canal: `<id ou nome>@<servidor>`. O nome
 * sozinho ("lcx") pode repetir entre contas Stevo diferentes; com o servidor
 * junto, duas instâncias distintas nunca colidem no índice único.
 */
export function referenciaDaInstancia(instancia: string, servidor: string): string {
  return `${instancia.trim()}@${new URL(servidor).hostname}`;
}

export type DesfechoPorCredenciais =
  | {
      ok: true;
      channelSessionId: string;
      webhookUrl: string;
      webhookRegistrado: boolean;
      conectada: boolean;
      telefone: string | null;
    }
  | { ok: false; reason: string; status: number };

export async function conectarInstanciaPorCredenciais(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    instancia: string;
    servidor: string;
    apiKey: string;
    baseUrlPublica: string;
    userId: string;
    requestId: string;
  },
): Promise<DesfechoPorCredenciais> {
  const servidor = servidorValido(input.servidor);
  if (!servidor) {
    return {
      ok: false,
      reason: "Servidor inválido. Use o endereço do campo Servidor no painel da Stevo (começa com https://sm-).",
      status: 422,
    };
  }
  const instancia = input.instancia.trim();
  const apiKey = input.apiKey.trim();
  if (!instancia || !apiKey) return { ok: false, reason: "Informe a instância e a API key.", status: 422 };

  const creds = { servidor, apiKey };
  let estado: Awaited<ReturnType<typeof estadoDaInstancia>>;
  try {
    estado = await estadoDaInstancia(creds);
  } catch (err) {
    if (err instanceof StevoServidorError && (err.status === 401 || err.status === 403)) {
      return { ok: false, reason: "O servidor da Stevo recusou esta API key. Confira a chave da instância.", status: 422 };
    }
    return { ok: false, reason: "Não foi possível falar com o servidor da instância. Confira o endereço.", status: 502 };
  }

  const ref = referenciaDaInstancia(instancia, servidor);
  let outra: { id: string; organization_id: string } | null;
  try {
    outra = await instanciaEmUso(admin, ref);
  } catch {
    return { ok: false, reason: "Não foi possível conferir a instância agora.", status: 503 };
  }
  if (outra && outra.organization_id !== input.organizationId) {
    return { ok: false, reason: "Esta instância já está conectada em outra empresa.", status: 409 };
  }

  const sessoes = await listarSessoesHospedadas(admin, input.organizationId);
  const existente = sessoes.find((s) => s.instanceId === ref) ?? null;
  const pathToken = existente?.webhookPathToken ?? randomBytes(24).toString("hex");
  const webhookUrl = `${input.baseUrlPublica.replace(/\/+$/, "")}/api/v1/webhooks/channel/${pathToken}`;

  // Registrar a URL na instância é o que faz a mensagem chegar. Se o servidor
  // recusar o formato do pedido, a conexão é gravada mesmo assim e a tela
  // mostra a URL para colar no painel da Stevo (Configurações → Webhook).
  let webhookRegistrado = false;
  try {
    await registrarWebhookNativo(creds, webhookUrl);
    webhookRegistrado = true;
  } catch {
    webhookRegistrado = false;
  }

  const tokenCifrado = await encryptWebhookSecret(admin, apiKey);
  const segredoInerte = await encryptWebhookSecret(admin, randomBytes(32).toString("hex"));
  if (!tokenCifrado || !segredoInerte) {
    return { ok: false, reason: "Cifra indisponível nesta instalação — a chave não foi gravada.", status: 422 };
  }

  const linha = {
    organization_id: input.organizationId,
    provider: CHANNEL_PROVIDER_STEVO,
    stevo_instance_id: ref,
    stevo_server_url: servidor,
    stevo_instance_token_encrypted: tokenCifrado,
    webhook_secret_encrypted: segredoInerte,
    webhook_path_token: pathToken,
    display_name: existente?.displayName || estado.nome || instancia,
    phone_number: estado.telefone ? `+${estado.telefone}` : (existente?.phoneNumber ?? null),
    status: estado.conectada ? "WORKING" : "SCAN_QR_CODE",
  };

  if (existente) {
    const r = await reactivateChannelSession(
      admin,
      { organizationId: input.organizationId, channelSessionId: existente.id, archivedAt: existente.archivedAt },
      linha,
      { userId: input.userId, requestId: input.requestId, metadata: { provider: CHANNEL_PROVIDER_STEVO } },
    );
    if (r.error) return { ok: false, reason: r.error.message ?? "Não foi possível atualizar a conexão.", status: 500 };
    return { ok: true, channelSessionId: existente.id, webhookUrl, webhookRegistrado, conectada: estado.conectada, telefone: estado.telefone };
  }

  const { data, error } = await admin
    .from("channel_sessions")
    .insert({ ...linha, created_by: input.userId, metadata: metadataInicialDoCanal() })
    .select("id")
    .maybeSingle();
  const id = (data as { id: string } | null)?.id;
  if (error || !id) return { ok: false, reason: error?.message ?? "Não foi possível gravar a conexão.", status: 500 };
  return { ok: true, channelSessionId: id, webhookUrl, webhookRegistrado, conectada: estado.conectada, telefone: estado.telefone };
}
