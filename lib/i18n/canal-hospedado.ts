/**
 * Textos da aba "WhatsApp hospedado" em Conexões
 * (`components/connections/CanalHospedadoClient.tsx`). A chave é o português.
 */
export const TEXTOS_CANAL_HOSPEDADO = {
  "Instância conectada, mas o webhook não foi registrado automaticamente. Copie a URL do webhook abaixo e cole no painel do provedor (Configurações → Webhook).":
    {
      es: "Instancia conectada, pero el webhook no se registró automáticamente. Copia la URL del webhook de abajo y pégala en el panel del proveedor (Configuración → Webhook).",
    },
  "Instância conectada. As conversas dela chegam ao Inbox.": { es: "Instancia conectada. Sus conversaciones llegan al Inbox." },
  "Instância desconectada do CRM. Ela continua existindo no provedor.": {
    es: "Instancia desconectada del CRM. Sigue existiendo en el proveedor.",
  },
  "URL copiada.": { es: "URL copiada." },
  "WhatsApp hospedado": { es: "WhatsApp alojado" },
  'Leia o QR Code no painel do provedor e copie, do quadro "Dados para integração" da instância, o nome da instância, o servidor e a API key. As conversas chegam ao Inbox e o agente de IA responde pelo mesmo número.':
    {
      es: 'Escanea el código QR en el panel del proveedor y copia, del cuadro "Datos para integración" de la instancia, el nombre de la instancia, el servidor y la API key. Las conversaciones llegan al Inbox y el agente de IA responde por el mismo número.',
    },
  "número ainda não pareado": { es: "número aún no emparejado" },
  "Ler QR no provedor": { es: "Escanear QR en el proveedor" },
  "URL do webhook (já registrada na instância)": { es: "URL del webhook (ya registrada en la instancia)" },
  "Nome da instância": { es: "Nombre de la instancia" },
  Servidor: { es: "Servidor" },
  "API key da instância": { es: "API key de la instancia" },
  "A API key é guardada cifrada e não é mostrada de novo depois de gravada.": {
    es: "La API key se guarda cifrada y no se vuelve a mostrar después de guardarla.",
  },
  "Conectar instância": { es: "Conectar instancia" },
  "A instância é testada no servidor antes de ser gravada, e o webhook é registrado nela no mesmo passo.": {
    es: "La instancia se prueba en el servidor antes de guardarse, y el webhook se registra en ella en el mismo paso.",
  },
} as const;
