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
 * Conectar uma instância de WhatsApp HOSPEDADA no provedor (o QR é lido no
 * painel dele; o motor roda lá). Um passo só: colar o ID da instância — ou o
 * link dela no painel. O servidor confere a instância, garante o webhook de
 * conta e só então grava (ver `app/api/v1/channels/hospedado/route.ts`).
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
}

interface Estado {
  label: string;
  configured: boolean;
  connections: Conexao[];
}

export function CanalHospedadoClient() {
  const t = useT();
  const qc = useQueryClient();
  const { data: estado = null } = useQuery({
    queryKey: ["canal-hospedado"],
    queryFn: async () => (await apiClient.get<{ data: Estado }>(ROTA)).data,
  });
  const [instancia, setInstancia] = useState("");
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = () => qc.invalidateQueries({ queryKey: ["canal-hospedado"] });

  const conectar = async () => {
    setOcupado("conectar");
    try {
      await apiClient.post(ROTA, { instancia });
      setInstancia("");
      toast.success(t("Instância conectada. As conversas dela chegam ao Inbox."));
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

  return (
    <div className="flex flex-col gap-4" data-testid="canal-hospedado">
      <Card className="flex flex-col gap-4 p-4">
        <div>
          <h3 className="text-sm font-semibold">
            {t("WhatsApp hospedado")} {estado?.label ? `(${estado.label})` : ""}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "Leia o QR Code no painel do provedor e cole aqui o ID da instância (ou o link dela). As conversas chegam ao Inbox e o agente de IA responde pelo mesmo número.",
            )}
          </p>
        </div>

        {estado && !estado.configured && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            {t("A chave de conta do provedor ainda não foi configurada nesta instalação (veja o .env do servidor).")}
          </p>
        )}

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
            <ChannelAiAccess channelId={c.channel_session_id} phoneTesting={false} />
          </div>
        ))}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-hospedado-instancia">{t("ID ou link da instância")}</Label>
          <Input
            id="canal-hospedado-instancia"
            value={instancia}
            onChange={(e) => setInstancia(e.target.value)}
            placeholder="94c09eed-afa1-48d9-a162-af6879384423"
            autoComplete="off"
          />
        </div>

        <div>
          <Button onClick={conectar} disabled={ocupado !== null || instancia.trim().length < 36 || estado?.configured === false}>
            {ocupado === "conectar" ? t("Verificando…") : t("Conectar instância")}
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t("A instância é conferida no provedor antes de ser gravada, e a entrega das mensagens é registrada no mesmo passo.")}
          </p>
        </div>
      </Card>
    </div>
  );
}
