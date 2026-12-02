/**
 * Porta NEUTRA do canal de WhatsApp hospedado no provedor (QR cujo motor roda
 * lá, não num contêiner desta instalação).
 *
 * Existe para a rota e a tela importarem por um nome que não cita o provedor
 * (`lint:channels`, invariante 1 de `docs/doctrine/restricao-de-canal.md`): a
 * implementação mora no diretório do provedor e muda sem mexer em quem chama.
 */
export {
  canalHospedadoConfigurado,
  conectarInstanciaHospedada,
  idDaInstanciaColada,
  listarSessoesHospedadas,
  PROVIDER_DO_CANAL_HOSPEDADO,
  ROTULO_DO_CANAL_HOSPEDADO,
  type DesfechoDaConexaoHospedada,
  type SessaoHospedada,
} from "./stevo/connect";
export { conectarInstanciaPorCredenciais, type DesfechoPorCredenciais } from "./stevo/connect";
