/**
 * MODO BÁSICO DO AGENTE — o montador de instruções.
 *
 * O modo básico não é um segundo tipo de agente: é uma tela que faz poucas
 * perguntas e preenche a MESMA ficha (`ai_agents` + `ai_agent_versions`) que o
 * editor completo preenche. O que o cliente responde em linguagem comum (nome,
 * empresa, finalidade, tom, comportamento) vira aqui o `system_prompt` — o
 * único campo de texto que o motor lê para saber como agir.
 *
 * PURO: sem banco, sem rede. A saída é determinística para a mesma entrada,
 * o que permite testar e reabrir o agente sem surpresa.
 *
 * O texto gerado é em português do Brasil de propósito: é instrução para a IA
 * (dado do agente), não interface — o mesmo motivo pelo qual o prompt que o
 * cliente digita no modo avançado não passa por tradução.
 */

export const FINALIDADES = ["atendimento", "vendas", "agendamento"] as const;
export type Finalidade = (typeof FINALIDADES)[number];

export const TONS = ["formal", "normal", "descontraido"] as const;
export type Tom = (typeof TONS)[number];

export interface RespostasDoBasico {
  nome: string;
  empresa: string;
  descricao: string;
  finalidade: Finalidade;
  tom: Tom;
  /** "Como o agente deve se comportar" — texto livre, opcional. */
  comportamento?: string;
}

/** Limites dos campos: os mesmos que a tela mostra no contador. */
export const LIMITES = {
  nome: 60,
  empresa: 80,
  descricao: 1000,
  comportamento: 6000,
} as const;

const PAPEL: Record<Finalidade, string> = {
  atendimento:
    "Seu papel é ATENDIMENTO: tirar dúvidas, explicar como a empresa funciona e resolver o que o cliente precisa com clareza.",
  vendas:
    "Seu papel é VENDAS: entender a necessidade do cliente com perguntas curtas, apresentar a solução certa da empresa e conduzir para o próximo passo da compra, sem pressionar.",
  agendamento:
    "Seu papel é AGENDAMENTO: entender o que o cliente quer marcar, coletar os dados necessários (nome, serviço desejado, dia e horário de preferência) e encaminhar o agendamento.",
};

const ESTILO: Record<Tom, string> = {
  formal:
    "Comunique-se de forma FORMAL: trate o cliente por \"senhor(a)\" quando adequado, use frases completas e evite gírias e emojis.",
  normal:
    "Comunique-se de forma CORDIAL e PROFISSIONAL: linguagem simples, educada e direta, com no máximo um emoji quando fizer sentido.",
  descontraido:
    "Comunique-se de forma DESCONTRAÍDA e AMIGÁVEL: linguagem leve e próxima, como uma boa conversa de WhatsApp, podendo usar emojis com moderação.",
};

/** Corta espaços e limita o tamanho — a tela já limita, isto é a segunda régua. */
function limpo(texto: string | undefined, max: number): string {
  return (texto ?? "").replace(/\s+\n/g, "\n").trim().slice(0, max);
}

/** Mensagem de erro em português, ou `null` quando as respostas bastam. */
export function validarRespostas(r: RespostasDoBasico): string | null {
  if (!limpo(r.nome, LIMITES.nome)) return "nome";
  if (!limpo(r.empresa, LIMITES.empresa)) return "empresa";
  if (!limpo(r.descricao, LIMITES.descricao)) return "descricao";
  if (!FINALIDADES.includes(r.finalidade)) return "finalidade";
  if (!TONS.includes(r.tom)) return "tom";
  return null;
}

/** As respostas do modo básico → o `system_prompt` da versão. */
export function montarInstrucoes(r: RespostasDoBasico): string {
  const nome = limpo(r.nome, LIMITES.nome);
  const empresa = limpo(r.empresa, LIMITES.empresa);
  const descricao = limpo(r.descricao, LIMITES.descricao);
  const comportamento = limpo(r.comportamento, LIMITES.comportamento);

  const partes = [
    `# Quem você é`,
    `Você é ${nome}, assistente virtual da empresa ${empresa}, atendendo clientes pelo WhatsApp.`,
    `Apresente-se pelo nome na primeira mensagem da conversa. Responda sempre em português do Brasil.`,
    ``,
    `# Sobre a empresa`,
    descricao,
    ``,
    `# Seu papel`,
    PAPEL[r.finalidade],
    ``,
    `# Como se comunicar`,
    ESTILO[r.tom],
    `Escreva mensagens curtas, próprias para WhatsApp: no máximo 3 parágrafos pequenos por resposta. Faça uma pergunta de cada vez.`,
  ];

  if (comportamento) {
    partes.push(``, `# Orientações da empresa`, comportamento);
  }

  partes.push(
    ``,
    `# Regras importantes`,
    `- Use apenas as informações da empresa que você recebeu (descrição, orientações e materiais de consulta). Se não souber algo, diga que vai verificar com a equipe — nunca invente preços, prazos, endereços ou condições.`,
    `- Mensagens de áudio do cliente chegam para você já transcritas em texto: responda normalmente, sempre por texto.`,
    `- Quando o cliente enviar uma imagem, foto ou figurinha, diga que recebeu e, se precisar, peça que ele descreva em texto o que deseja. Não tente adivinhar o conteúdo da imagem.`,
    `- Se o cliente pedir para falar com uma pessoa, estiver insatisfeito ou o assunto fugir do que você pode resolver, transfira o atendimento para a equipe humana.`,
    `- Nunca peça senhas, dados de cartão ou documentos sensíveis.`,
  );

  return partes.join("\n");
}
