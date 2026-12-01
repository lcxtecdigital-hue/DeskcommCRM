import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  canalHospedadoConfigurado,
  conectarInstanciaHospedada,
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

const conectarSchema = z.object({ instancia: z.string().trim().min(36).max(300) });

export async function GET(): Promise<NextResponse> {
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
  const instanceId = parsed.success ? idDaInstanciaColada(parsed.data.instancia) : null;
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
