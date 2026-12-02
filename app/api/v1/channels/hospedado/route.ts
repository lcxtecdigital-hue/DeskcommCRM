import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  canalHospedadoConfigurado,
  conectarInstanciaHospedada,
  conectarInstanciaPorCredenciais,
  idDaInstanciaColada,
  listarSessoesHospedadas,
  ROTULO_DO_CANAL_HOSPEDADO,
} from "@/lib/channels/hospedado";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

/**
 * GET  /api/v1/channels/hospedado — as instâncias hospedadas conectadas a esta organização.
 * POST /api/v1/channels/hospedado — confere a instância no provedor, garante o
 *                                   webhook de conta e só então grava a conexão.
 *
 * "Hospedado" = WhatsApp por QR cujo motor roda no provedor, não num contêiner
 * desta instalação. O caminho e o corpo NÃO citam o provider: quem é, como se
 * chamam as colunas e como se registra o webhook moram em `lib/channels/`
 * (invariante 1 de `docs/doctrine/restricao-de-canal.md`, vigiado por
 * `lint:channels`).
 *
 * Conectar expõe a conta da empresa: decisão de `admin`. Nenhuma resposta
 * devolve a chave de conta nem o segredo do webhook.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Dois jeitos de conectar:
 *   - por INSTÂNCIA (o padrão da tela): `instancia` + `servidor` + `chave`, os
 *     três dados de "Dados para integração" no painel do provedor;
 *   - pela chave de CONTA da instalação: só `instancia` (id ou link).
 */
const conectarSchema = z.object({
  instancia: z.string().trim().min(1).max(300),
  servidor: z.string().trim().max(300).optional(),
  chave: z.string().trim().max(500).optional(),
});

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_hosted" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  let sessoes;
  try {
    sessoes = await listarSessoesHospedadas(admin, authz.org.orgId);
  } catch (err) {
    return fail("internal_error", err instanceof Error ? err.message : "lookup_failed", 500, { requestId });
  }

  return ok(
    {
      label: ROTULO_DO_CANAL_HOSPEDADO,
      configured: await canalHospedadoConfigurado(),
      connections: sessoes
        .filter((s) => !s.archivedAt)
        .map((s) => ({
          channel_session_id: s.id,
          instance_id: s.instanceId,
          display_name: s.displayName,
          phone_number: s.phoneNumber,
          status: s.status,
          // A URL do webhook nativo, para colar no painel se o registro automático falhou.
          webhook_url:
            s.porInstancia && s.webhookPathToken
              ? `${basePublicaDaInstalacao(req)}/api/v1/webhooks/channel/${s.webhookPathToken}`
              : null,
        })),
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_hosted" });
  if (!authz.ok) return authz.response;

  const parsed = conectarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_request", "Informe a instância.", 422, { requestId });
  }

  // ── Por instância: ID + servidor + API key ────────────────────────────────
  if (parsed.data.servidor || parsed.data.chave) {
    if (!parsed.data.servidor || !parsed.data.chave) {
      return fail("invalid_request", "Informe a instância, o servidor e a API key.", 422, { requestId });
    }
    const admin = createAdminClient();
    const r = await conectarInstanciaPorCredenciais(admin, {
      organizationId: authz.org.orgId,
      instancia: parsed.data.instancia,
      servidor: parsed.data.servidor,
      apiKey: parsed.data.chave,
      baseUrlPublica: basePublicaDaInstalacao(req),
      userId: authz.user.id,
      requestId,
    });
    if (!r.ok) return fail("invalid_request", r.reason, r.status, { requestId });
    void audit({
      action: "channel.connected",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "channel_session",
      resourceId: r.channelSessionId,
      requestId,
      // NUNCA a API key.
      metadata: { canal: "hospedado", modo: "instancia", webhook_registrado: r.webhookRegistrado },
    });
    return ok(
      {
        connected: true,
        channel_session_id: r.channelSessionId,
        paired: r.conectada,
        phone_number: r.telefone,
        webhook_url: r.webhookUrl,
        webhook_registered: r.webhookRegistrado,
      },
      { requestId },
    );
  }

  const instanceId = idDaInstanciaColada(parsed.data.instancia);
  if (!instanceId) {
    return fail("invalid_request", "Cole o ID da instância (ou o link dela no painel do provedor).", 422, {
      requestId,
    });
  }

  const admin = createAdminClient();
  const resultado = await conectarInstanciaHospedada(admin, {
    organizationId: authz.org.orgId,
    instanceId,
    baseUrlPublica: basePublicaDaInstalacao(req),
    userId: authz.user.id,
    requestId,
  });
  if (!resultado.ok) return fail("invalid_request", resultado.reason, resultado.status, { requestId });

  void audit({
    action: "channel.connected",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "channel_session",
    resourceId: resultado.channelSessionId,
    requestId,
    metadata: { canal: "hospedado", instance_id: resultado.instancia.id },
  });

  return ok(
    {
      connected: true,
      channel_session_id: resultado.channelSessionId,
      display_name: resultado.instancia.name,
      phone_number: resultado.instancia.phone_number,
      paired: resultado.instancia.connected,
    },
    { requestId },
  );
}
