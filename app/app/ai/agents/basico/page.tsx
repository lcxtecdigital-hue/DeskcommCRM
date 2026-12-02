import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { idsDosProvedoresOferecidos } from "@/lib/ai/pontos/provedores-oferecidos";
import { lerAmbiente } from "@/lib/instalacao/ambiente";
import { escolherModeloNoCatalogo } from "@/lib/ai/agents/escolher-modelo";
import { escolherProvedorEChave, type ChaveDisponivel } from "@/lib/ai/agents/basico/cerebro-padrao";

import { AssistenteBasico, type CerebroDoBasico } from "./_components/AssistenteBasico";

export const dynamic = "force-dynamic";

/**
 * Criar agente — MODO BÁSICO.
 *
 * Poucas perguntas, e o resultado é um agente igual ao do editor completo
 * (mesma Action de criação, mesma publicação). O provedor, a chave e o modelo
 * são escolhidos aqui, no servidor, para o cliente não precisar saber o que é
 * "modelo de IA".
 */
export default async function NovoAgenteBasicoPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) redirect("/403");

  const supabase = await createClient();
  const admin = createAdminClient();
  const [orgRes, credentialsRes, canais, oferecidos] = await Promise.all([
    supabase.from("organizations").select("settings").eq("id", activeOrg.orgId).maybeSingle(),
    supabase
      .from("ai_provider_credentials_safe")
      .select("id, provider, is_active, validated_at")
      .eq("organization_id", activeOrg.orgId),
    listSelectableChannels(supabase, activeOrg.orgId),
    idsDosProvedoresOferecidos(admin),
  ]);

  const ambiente = lerAmbiente();
  const provedoresDaInstalacao = Object.entries(ambiente.chavesDeProvedor)
    .filter(([, tem]) => tem)
    .map(([id]) => id);

  const escolha = escolherProvedorEChave({
    provedorDaOrganizacao: (orgRes.data?.settings as { llm?: { provider?: string } } | null)?.llm?.provider,
    chaves: (credentialsRes.data ?? []) as ChaveDisponivel[],
    provedoresDaInstalacao,
    provedoresOferecidos: oferecidos,
  });

  let cerebro: CerebroDoBasico;
  if (!escolha.ok) {
    cerebro = { ok: false, motivo: "sem_chave" };
  } else {
    const modelo = await escolherModeloNoCatalogo(admin, escolha.provider);
    cerebro =
      modelo && modelo.escolhido
        ? { ok: true, provider: escolha.provider, credentialId: escolha.credentialId, model: modelo.modelId }
        : { ok: false, motivo: "sem_modelo" };
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <AssistenteBasico cerebro={cerebro} canais={canais} />
    </div>
  );
}
