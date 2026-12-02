/**
 * MODO BÁSICO — qual "cérebro" (provedor + chave + modelo) o agente novo usa.
 *
 * O modo básico não pergunta isso ao cliente. A regra, em ordem:
 *   1. o provedor que a organização já escolheu (`settings.llm.provider`),
 *      se houver chave ativa para ele (da organização ou da instalação);
 *   2. senão, o provedor da primeira chave ativa da organização
 *      (validadas antes das não validadas);
 *   3. senão, o primeiro provedor com chave na instalação (`.env`).
 * O modelo sai do catálogo do provedor (`escolherModeloNoCatalogo`), o mesmo
 * ponto que a criação pela API usa. No modo avançado dá para trocar tudo.
 *
 * PURO: recebe o que a página leu e devolve a escolha ou o motivo da recusa.
 */

export const CHAVE_DA_INSTALACAO_BASICO = "__instalacao__";

export interface ChaveDisponivel {
  id: string;
  provider: string;
  is_active: boolean;
  validated_at: string | null;
}

export type EscolhaDeCerebro =
  | { ok: true; provider: string; credentialId: string }
  | { ok: false; motivo: "sem_chave" };

export function escolherProvedorEChave(args: {
  provedorDaOrganizacao?: string | null;
  chaves: ChaveDisponivel[];
  provedoresDaInstalacao: string[];
  provedoresOferecidos: string[];
}): EscolhaDeCerebro {
  const oferecido = (p: string) => args.provedoresOferecidos.includes(p);
  const ativas = args.chaves
    .filter((c) => c.is_active && oferecido(c.provider))
    .sort((a, b) => Number(!!b.validated_at) - Number(!!a.validated_at));
  const daInstalacao = args.provedoresDaInstalacao.filter(oferecido);

  const chaveDo = (p: string): string | null => {
    const daOrg = ativas.find((c) => c.provider === p);
    if (daOrg) return daOrg.id;
    if (daInstalacao.includes(p)) return CHAVE_DA_INSTALACAO_BASICO;
    return null;
  };

  const preferido = args.provedorDaOrganizacao ?? null;
  if (preferido && oferecido(preferido)) {
    const chave = chaveDo(preferido);
    if (chave) return { ok: true, provider: preferido, credentialId: chave };
  }
  const primeira = ativas[0];
  if (primeira) return { ok: true, provider: primeira.provider, credentialId: primeira.id };
  const daEnv = daInstalacao[0];
  if (daEnv) return { ok: true, provider: daEnv, credentialId: CHAVE_DA_INSTALACAO_BASICO };
  return { ok: false, motivo: "sem_chave" };
}
