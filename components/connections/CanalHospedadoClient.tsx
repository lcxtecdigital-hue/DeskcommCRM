"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { useT } from "@/hooks/i18n/useT";
import { ChannelAiAccess } from "./ChannelAiAccess";

/**
 * Conectar um WhatsApp HOSPEDADO no provedor (o QR é lido no painel dele; o
 * motor roda lá). Pede os três dados que o painel do provedor mostra em
 * "Dados para integração" — instância, servidor e API key — e o servidor
 * confere a instância, registra o webhook nela e só então grava
 * (ver `app/api/v1/channels/hospedado/route.ts`).
 *
 * O nome do provedor vem do servidor, porque a tela não pode nomeá-lo
 * (`lint:channels`).
 */

const ROTA = "/api/v1/channels/hospedado";

interface Conexao {
  channel_session_id: string;
  instance_id: string | null;
  display_name: string | null;
  phone_number: string | null;
  status: string | null;
  webhook_url: string | null;
}

interface Estado {
  label: string;
  configured: boolean;
  connections: Conexao[];
}

interface RespostaDaConexao {
  data: { webhook_url?: string | null; webhook_registered?: boolean; paired?: boolean };
}

export function CanalHospedadoClient() {
  const t = useT();
  const qc = useQueryClient();
  const { data: estado = null } = useQuery({
    queryKey: ["canal-hospedado"],
    queryFn: async () => (await apiClient.get<{ data: Estado }>(ROTA)).data,
  });
  const [instancia, setInstancia] = useState("");
  const [servidor, setServidor] = useState("");
  const [chave, setChave] = useState("");
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = () => qc.invalidateQueries({ queryKey: ["canal-hospedado"] });
  const pronto = instancia.trim().length > 0 && servidor.trim().length > 0 && chave.trim().length > 0;

  const conectar = async () => {
    setOcupado("conectar");
    try {
      const r = await apiClient.post<RespostaDaConexao>(ROTA, { instancia, servidor, chave });
      // A chave sai da memória da tela assim que é gravada: ela não volta num GET.
      setChave("");
      setInstancia("");
      setServidor("");
      if (r?.data?.webhook_registered === false) {
        toast.warning(
          t("Instância conectada, mas o webhook não foi registrado automaticamente. Copie a URL do webhook abaixo e cole no painel do provedor (Configurações → Webhook)."),
        );
      } else {
        toast.success(t("Instância conectada. As conversas dela chegam ao Inbox."));
      }
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível conectar."));
    } finally {
      setOcupado(null);
    }
  };

  const desconectar = async (id: string) => {
    setOcupado(id);
    try {
      await apiClient.delete(`/api/v1/channel-sessions/${id}`);
      toast.success(t("Instância desconectada do CRM. Ela continua existindo no provedor."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível desconectar."));
    } finally {
      setOcupado(null);
    }
  };

  const copiar = async (texto: string) => {
    try {
      await navigator.clipboard.writeText(texto);
      toast.success(t("URL copiada."));
    } catch {
      toast.error(t("Não foi possível copiar. Selecione e copie manualmente."));
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="canal-hospedado">
      <Card className="flex flex-col gap-4 p-4">
        <div>
          <h3 className="text-sm font-semibold">
            {t("WhatsApp hospedado")} {estado?.label ? `(${estado.label})` : ""}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "Leia o QR Code no painel do provedor e copie, do quadro \"Dados para integração\" da instância, o nome da instância, o servidor e a API key. As conversas chegam ao Inbox e o agente de IA responde pelo mesmo número.",
            )}
          </p>
        </div>

        {(estado?.connections ?? []).map((c) => (
          <div key={c.channel_session_id} className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <div>
                <p className="font-medium">{c.display_name ?? "—"}</p>
                <p className="text-xs text-muted-foreground">{c.phone_number ?? t("número ainda não pareado")}</p>
              </div>
              <div className="flex items-center gap-2">
                {c.status === "WORKING" ? (
                  <Badge variant="secondary">{t("Conectado")}</Badge>
                ) : (
                  <Badge variant="outline">{t("Ler QR no provedor")}</Badge>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => desconectar(c.channel_session_id)}
                  disabled={ocupado !== null}
                >
                  {ocupado === c.channel_session_id ? t("Desconectando…") : t("Desconectar")}
                </Button>
              </div>
            </div>
            {c.webhook_url && (
              <div className="flex flex-col gap-1">
                <Label className="text-xs">{t("URL do webhook (já registrada na instância)")}</Label>
                <div className="flex gap-2">
                  <Input readOnly value={c.webhook_url} className="font-mono text-xs" />
                  <Button variant="outline" size="sm" onClick={() => copiar(c.webhook_url!)}>
                    {t("Copiar")}
                  </Button>
                </div>
              </div>
            )}
            <ChannelAiAccess channelId={c.channel_session_id} phoneTesting={false} />
          </div>
        ))}

        <div className="grid gap-3 md:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="canal-hospedado-instancia">{t("Nome da instância")}</Label>
            <Input
              id="canal-hospedado-instancia"
              value={instancia}
              onChange={(e) => setInstancia(e.target.value)}
              placeholder="lcx"
              autoComplete="off"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="canal-hospedado-servidor">{t("Servidor")}</Label>
            <Input
              id="canal-hospedado-servidor"
              value={servidor}
              onChange={(e) => setServidor(e.target.value)}
              placeholder="https://sm-xxxx..."
              autoComplete="off"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="canal-hospedado-chave">{t("API key da instância")}</Label>
            <Input
              id="canal-hospedado-chave"
              type="password"
              value={chave}
              onChange={(e) => setChave(e.target.value)}
              autoComplete="off"
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("A API key é guardada cifrada e não é mostrada de novo depois de gravada.")}
        </p>

        <div>
          <Button onClick={conectar} disabled={ocupado !== null || !pronto}>
            {ocupado === "conectar" ? t("Verificando…") : t("Conectar instância")}
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t("A instância é testada no servidor antes de ser gravada, e o webhook é registrado nela no mesmo passo.")}
          </p>
        </div>
      </Card>
    </div>
  );
}
