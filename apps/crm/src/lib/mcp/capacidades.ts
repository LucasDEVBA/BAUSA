import { JANELA_DUPLICATA_MS, LIMITE_ACOES_HORA, LIMITE_ENVIOS_AVULSOS_HORA, LIMITE_ENVIOS_HORA } from "./limites";
import { VALIDADE_TOKEN_TELA_MS } from "./token-tela";

// ════════════════════════════════════════════════════════════════════════
// O que o conector do Claude faz, em linguagem de gente: fonte única do
// texto da tela de consentimento (/oauth/consent). O teste do servidor
// (ferramentas.test.ts) cobra que TODA ferramenta registrada apareça aqui e
// que nada aqui aponte para ferramenta que não existe — a tela nunca promete
// menos nem mais do que o conector entrega.
// ════════════════════════════════════════════════════════════════════════

export interface Capacidade {
  readonly titulo: string;
  readonly detalhe: string;
  /** Ferramentas MCP que entregam esta capacidade. */
  readonly ferramentas: readonly string[];
}

export interface GrupoCapacidades {
  readonly titulo: string;
  readonly itens: readonly Capacidade[];
}

const MINUTO_MS = 60_000;

export const CONSULTAS: readonly GrupoCapacidades[] = [
  {
    titulo: "Leads e fila de aprovação",
    itens: [
      {
        titulo: "Buscar leads",
        detalhe:
          "Procura em toda a base pelo nome do atleta ou do responsável, e-mail ou telefone e mostra a classe da IA, a decisão da fila e a etapa do deal.",
        ferramentas: ["buscar_leads"],
      },
      {
        titulo: "Dossiê do lead",
        detalhe:
          "Tudo de um cadastro: respostas do formulário, classificação da IA (classe, score, sinais e motivo), decisão da fila, deal e reunião.",
        ferramentas: ["dossie_lead"],
      },
      {
        titulo: "Fila de aprovação",
        detalhe:
          "Leads QUENTE e MORNO esperando a sua decisão, do maior score financeiro para o menor, com faixa de investimento, profissão do responsável e o motivo da IA.",
        ferramentas: ["fila_aprovacao"],
      },
    ],
  },
  {
    titulo: "Pipeline e funil",
    itens: [
      {
        titulo: "Quadro do pipeline",
        detalhe:
          "As colunas com os nomes que você configurou e os deals de cada uma: atleta, responsável, próxima ação e prazo, valor estimado e reunião.",
        ferramentas: ["listar_deals"],
      },
      {
        titulo: "Resumo do pipeline",
        detalhe:
          "Deals por etapa, contratos ganhos e perdidos e a taxa de conversão, com a mesma regra do Pipeline e do War Room.",
        ferramentas: ["resumo_pipeline"],
      },
      {
        titulo: "Funil do período",
        detalhe:
          "Cadastros dos últimos dias por classe da IA, aprovados e reprovados na fila, reuniões marcadas e contratos assinados.",
        ferramentas: ["funil_periodo"],
      },
    ],
  },
  {
    titulo: "WhatsApp e e-mail",
    itens: [
      {
        titulo: "Conversas do WhatsApp",
        detalhe:
          "Todas as conversas, com busca por nome ou número e a prévia da última mensagem: quem espera resposta da equipe, primeiro contato nunca respondido, quem ainda não respondeu e quem respondeu ao link sem agendar. Grupos ficam de fora.",
        ferramentas: ["caixa_whatsapp"],
      },
      {
        titulo: "Uma conversa do WhatsApp",
        detalhe:
          "As últimas mensagens de um lead ou de um número (registradas desde julho de 2026) e se a pessoa recebeu, leu e respondeu.",
        ferramentas: ["conversa_whatsapp"],
      },
      {
        titulo: "Caixa de e-mail",
        detalhe:
          "Os e-mails recebidos e enviados das caixas do Engine, com o lead vinculado, assunto, prévia e se o enviado foi entregue ou aberto. Endereços de fora aparecem mascarados.",
        ferramentas: ["caixa_email"],
      },
      {
        titulo: "Conversa de e-mail",
        detalhe: "O texto dos e-mails de uma conversa ou de um lead, do mais antigo para o mais novo.",
        ferramentas: ["conversa_email"],
      },
    ],
  },
  {
    titulo: "Reuniões e tarefas",
    itens: [
      {
        titulo: "Agenda de reuniões",
        detalhe: "Reuniões dos próximos e dos últimos dias, com etapa do deal, link e o resumo da transcrição.",
        ferramentas: ["agenda_reunioes"],
      },
      {
        titulo: "Tarefas abertas",
        detalhe: "Tarefas pendentes, em andamento ou atrasadas, por ordem de prazo, com o responsável.",
        ferramentas: ["tarefas_abertas"],
      },
    ],
  },
  {
    titulo: "Gestão",
    itens: [
      {
        titulo: "Painel executivo",
        detalhe:
          "Os números do War Room: receita do mês, pipeline em aberto, taxa de conversão, famílias em risco, fila de aprovação e alertas críticos.",
        ferramentas: ["painel_executivo"],
      },
      {
        titulo: "Cobrança",
        detalhe: "Parcelas atrasadas e as que vencem nos próximos dias, com valor, forma de pagamento e o atleta.",
        ferramentas: ["cobranca_parcelas"],
      },
      {
        titulo: "Marketing e CAC",
        detalhe: "Gasto de mídia, leads, clientes e custo de aquisição por lead, por lead qualificado e por cliente.",
        ferramentas: ["marketing_cac"],
      },
      {
        titulo: "Saúde do sistema",
        detalhe:
          "Os checks da Observabilidade: conexões (WhatsApp, banco, IA, agenda) e rotinas como entrada de leads e cobrança — sem os de automações e do chatbot.",
        ferramentas: ["saude_sistema"],
      },
      {
        titulo: "Fluxos (só visualizar)",
        detalhe:
          "Cada fluxo com canal, gatilho, se está ligado, entradas, capturas e leads, o funil por bloco e o escopo de envio. Não liga, não desliga e não edita.",
        ferramentas: ["fluxos_resumo"],
      },
    ],
  },
];

export const PREPAROS: readonly Capacidade[] = [
  {
    titulo: "Escrever mensagem",
    detalhe:
      "Escreve um rascunho de WhatsApp ou e-mail para a família de um lead e abre o compositor na conversa para você revisar e editar.",
    ferramentas: ["compor_mensagem"],
  },
  {
    titulo: "Preparar aprovação ou reprovação",
    detalhe: "Abre o quadro já preenchido com os dados do lead e a escolha: aprovar, aprovar sem mensagem ou reprovar.",
    ferramentas: ["preparar_decisao_lead"],
  },
  {
    titulo: "Preparar mudança de etapa",
    detalhe:
      "Abre o quadro com a etapa atual e a nova. Voltar etapa pede um motivo; marcar como perdido pede o motivo da perda.",
    ferramentas: ["preparar_mudanca_etapa"],
  },
  {
    titulo: "Preparar tarefa",
    detalhe: "Abre o quadro de uma tarefa para você, com prazo e prioridade, ligada ao deal do atleta quando houver.",
    ferramentas: ["preparar_tarefa"],
  },
];

export const ACOES_COM_CLIQUE: readonly Capacidade[] = [
  {
    titulo: "Enviar WhatsApp",
    detalhe: "Sai exatamente o texto que você revisou, para o WhatsApp da família daquele lead.",
    ferramentas: ["acao_enviar_mensagem"],
  },
  {
    titulo: "Enviar e-mail",
    detalhe: "Saem o assunto e o texto que você revisou, para o e-mail da família daquele lead.",
    ferramentas: ["acao_enviar_mensagem"],
  },
  {
    titulo: "Aprovar lead",
    detalhe:
      "O lead entra no pipeline. No quadro você escolhe se ele segue a régua de mensagens automáticas ou entra sem mensagem.",
    ferramentas: ["acao_aprovar_lead"],
  },
  {
    titulo: "Reprovar lead",
    detalhe: "O lead fica fora do pipeline e não recebe mensagens. O motivo é opcional.",
    ferramentas: ["acao_reprovar_lead"],
  },
  {
    titulo: "Mudar a etapa de um deal",
    detalhe:
      "Move o deal com os mesmos efeitos de mover no Pipeline. Se ele mudou de etapa depois que o quadro abriu, o Engine recusa.",
    ferramentas: ["acao_mover_deal"],
  },
  {
    titulo: "Criar tarefa",
    detalhe: "Cria a tarefa para você, com prazo e prioridade.",
    ferramentas: ["acao_criar_tarefa"],
  },
];

/** Ferramentas sem efeito próprio (não aparecem como capacidade na tela). */
export const FERRAMENTAS_INTERNAS: readonly string[] = [
  // Só entrega à tela o token que liga os botões de ação desta conexão.
  "abrir_sessao_tela",
];

export const TRAVAS: readonly string[] = [
  "Não entra na conversa normal: o Claude é instruído a usar o Easy Control só com um atalho /easy-… ou quando você pede a ele pelo nome.",
  "Só CEO e CTO com conta ativa conectam e usam o conector.",
  "Ações só pelo Claude no site ou no app. Outro aplicativo conectado fica só com as consultas.",
  "Nada muda no Engine sem o seu clique em Confirmar ou Enviar no quadro.",
  `Cada quadro vale ${VALIDADE_TOKEN_TELA_MS / MINUTO_MS} minutos e nunca executa duas vezes, nem com clique duplo.`,
  `Limite por hora: ${LIMITE_ACOES_HORA} ações e ${LIMITE_ENVIOS_HORA} mensagens. A mesma mensagem para o mesmo lead não sai de novo em ${JANELA_DUPLICATA_MS / MINUTO_MS} minutos.`,
  "A chave em Automações › Sistema desliga todas as ações na hora.",
  "Cada ação segue as mesmas regras do Engine e fica registrada com o seu nome.",
];

export const NUNCA_FAZ: readonly string[] = [
  "Não age sozinho: sem o seu clique, só consulta e prepara.",
  "Não apaga nada e não mexe em parcelas, usuários nem configurações.",
  "Não vê nem mexe em automações e no chatbot de boas-vindas.",
  "Não liga, não desliga e não edita fluxos, nem muda o escopo de envio: só mostra os números.",
  "Não envia mensagem em massa: cada envio é um lead, um texto revisado, um clique.",
  "O dossiê não traz endereço completo nem data de nascimento do atleta.",
];

// ── Conector de ENVIO (/api/mcp-envio): outro endereço, outra regra. A tela de
// consentimento é a mesma para os dois (o pedido OAuth não diz qual endereço a
// pessoa cadastrou), então ela mostra os dois lados, separados.
export const ENVIO_DIRETO: readonly Capacidade[] = [
  {
    titulo: "Enviar WhatsApp com /easy-whatsapp",
    detalhe: "Para um lead ou para qualquer número que você escrever, pelo WhatsApp da empresa.",
    ferramentas: ["enviar_whatsapp"],
  },
  {
    titulo: "Ver se a pessoa recebeu, leu e respondeu",
    detalhe: "Depois do envio, a tela mostra a conversa com aquele número e se atualiza sozinha por alguns minutos.",
    ferramentas: ["acompanhar_conversa"],
  },
  {
    titulo: "Enviar e-mail com /easy-email",
    detalhe: "Para um lead ou para qualquer endereço que você escrever, pela conta padrão da empresa.",
    ferramentas: ["enviar_email"],
  },
  {
    titulo: "Achar o contato pelo nome",
    detalhe: "Procura o lead pelo nome para enviar. Mostra só nome, telefone e e-mail mascarados.",
    ferramentas: ["buscar_contato"],
  },
];

export const TRAVAS_ENVIO: readonly string[] = [
  "Aqui não há quadro para clicar: a mensagem sai quando você manda no chat. O Claude pede a sua permissão antes de cada envio, a não ser que você escolha “sempre permitir”.",
  "O Claude é instruído a enviar só com /easy-whatsapp ou /easy-email e a ignorar o conector no resto da conversa.",
  `Limite por hora: ${LIMITE_ENVIOS_HORA} mensagens no total, ${LIMITE_ENVIOS_AVULSOS_HORA} delas para contatos fora do cadastro. Repetir pelo chat a mesma mensagem ao mesmo contato em menos de ${JANELA_DUPLICATA_MS / MINUTO_MS} minutos é bloqueado.`,
  "Um contato por vez. Não envia para grupo nem para lista.",
  "A chave em Automações › Sistema › Conector de envio do Claude desliga na hora.",
];

/** Toda ferramenta citada pela tela (para o teste de cobertura). */
export function ferramentasDescritas(): string[] {
  const itens = [...CONSULTAS.flatMap((g) => g.itens), ...PREPAROS, ...ACOES_COM_CLIQUE];
  return [...new Set([...itens.flatMap((c) => c.ferramentas), ...FERRAMENTAS_INTERNAS])].sort();
}

export const TOTAL_CONSULTAS = CONSULTAS.reduce((soma, g) => soma + g.itens.length, 0);
