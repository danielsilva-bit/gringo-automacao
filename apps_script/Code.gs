/**
 * GRINGO V1 — script único da planilha "Gringo_Automação"
 * Substitui os 4 scripts antigos (puxarClientesComCodigo2, processarLinha x3, onEdit/onChange soltos).
 *
 * O que ele faz:
 *  1. Cria a estrutura da planilha (aba Entrada + aba Config) na primeira execução.
 *  2. A cada linha nova em "Entrada" (inserida pelo SendPulse), extrai Nome/E-mail/CPF/Código
 *     do texto bruto da mensagem.
 *  3. Se veio "código: NNNNNN" na mensagem, procura esse código na aba "Estoque_base_Dados"
 *     (equivalente a um PROCV) e traz Marca/Modelo/Ano/Link/Loja/Cidade/Valor etc. do anúncio.
 *  4. Marca o status da linha: Pendente_RPA | Codigo_Sem_Match | Sem_Codigo.
 *  5. Expõe um Web App (doGet/doPost) para o robô de RPA (rodando no GitHub Actions)
 *     buscar os leads pendentes e, depois de preencher o formulário do anúncio,
 *     avisar de volta que foi enviado — e também expõe estatísticas agregadas
 *     (sem PII) pro dashboard público.
 *
 * INSTALAÇÃO (uma vez só):
 *  a) Extensions > Apps Script, na planilha Gringo_Automação. Cole este arquivo substituindo o Code.gs padrão.
 *  b) Rode a função `configurarPlanilhaV1` uma vez (autorize as permissões pedidas).
 *     Isso cria a aba "Entrada" e a aba "Config" com um token de segurança gerado automaticamente.
 *  c) Se a aba "Estoque_base_Dados" ou "Entrada" já existiam de antes (cabeçalho antigo, com
 *     menos colunas), rode `atualizarCabecalhoEstoque` e `atualizarCabecalhoEntrada` uma vez —
 *     elas só reescrevem a linha 1 (cabeçalho), nunca tocam nas linhas de dados já existentes.
 *  d) Rode `instalarGatilho` uma vez (cria o gatilho onChange instalável — necessário porque
 *     o SendPulse insere linhas via API, e o onEdit simples não dispara nesse caso).
 *  e) Deploy > Nova implantação > Aplicativo da Web. Executar como "Eu", Quem pode acessar "Qualquer pessoa".
 *     Copie a URL gerada — ela vai para o GitHub Actions (segredo SHEET_WEBAPP_URL).
 *  f) Na aba "Config", copie o valor de TOKEN — vai para o GitHub Actions (segredo SHEET_TOKEN).
 *  g) No SendPulse, aponte o(s) nó(s) "Inserir linha do Google Planilhas" para esta planilha,
 *     aba "Entrada", preenchendo nas colunas: Nome, Telefone, Data, Data_Hora, Mensagem
 *     (nessa ordem — é a mesma ordem que o fluxo atual já usa, só troca o destino).
 */

const ABA_ENTRADA = "Entrada";
const ABA_ESTOQUE = "Estoque_base_Dados";
const ABA_CONFIG = "Config";
const ABA_RELATORIO = "Relatorio_Destinatarios";
// Lojas credenciadas num banco parceiro (Credicarro). Coluna B dessa aba = ID
// de registro da loja, o mesmo valor de Id_Admix em Estoque_base_Dados/Entrada
// (coluna I em Estoque_base_Dados). Usada só pra marcar cada lead como
// "loja Credicarro? Sim/Não" no dashboard — não altera o fluxo de match/RPA.
const ABA_LOJAS_CREDICARRO = "lojas_Credicarro";

// As colunas novas (17-24) foram sempre ACRESCENTADAS no final, nunca inseridas
// no meio — isso preserva as posições de Status/Protocolo/Data_Envio_RPA que já
// existiam antes, então nenhum dado antigo precisa ser movido de coluna.
const COL = {
  TIMESTAMP: 1,
  NOME: 2,
  TELEFONE: 3,
  DATA: 4,
  DATA_HORA: 5,
  MENSAGEM: 6,
  EMAIL: 7,
  CPF: 8,
  CODIGO_ANUNCIO: 9,
  MARCA: 10,
  MODELO: 11,
  ANO: 12,
  LINK_ANUNCIO: 13,
  STATUS: 14,
  PROTOCOLO: 15,
  DATA_ENVIO_RPA: 16,
  TIPO_BASE: 17,
  VERSAO: 18,
  TYPE: 19,
  ID_ADMIX: 20,
  NOME_REVENDA: 21,
  REV_DDD: 22,
  VALOR_ANUNCIO: 23,
  CIDADE: 24,
  TENTATIVAS_REMATCH: 25,
  // O Daniel pediu em 15/09 pra colocar essa coluna nova em "Y", mas Y (25)
  // já é a Tentativas_Rematch (vestigial, mas ainda existe — ver comentário
  // dela mais abaixo/no histórico). Pra não remapear nada nem sobrescrever
  // uma coluna que já existe (convenção do projeto desde sempre: só
  // acrescenta à direita), essa entrou em Z (26) e eu avisei o Daniel dessa
  // troca de letra.
  TIPO_VEICULO: 26,
  // Match_Manual (AA, 27 — 15/09, a pedido do Daniel): ele preenche
  // Marca/Modelo/Ano/Codigo_Anuncio/Link_Anuncio na mão (por exemplo, achou
  // uma revenda por fora do sistema) e escreve um marcador qualquer aqui
  // (ex.: "manual_dan") pra avisar o sistema de que esse match foi feito à
  // mão e deve ser disparado pelo RPA como se fosse um rematch — ver seção
  // "Match manual" / função processarMatchesManuais().
  MATCH_MANUAL: 27,
};

const CABECALHO_ENTRADA = [
  "Timestamp", "Nome", "Telefone", "Data", "Data_Hora", "Mensagem",
  "Email", "CPF", "Codigo_Anuncio", "Marca", "Modelo", "Ano",
  "Link_Anuncio", "Status", "Protocolo", "Data_Envio_RPA",
  "Tipo_Base", "Versao", "Type", "Id_Admix", "Nome_Revenda", "Rev_DDD",
  "Valor_Anuncio", "Cidade", "Tentativas_Rematch", "Tipo_Veiculo",
  "Match_Manual",
];

// Mesma lógica: Codigo_Anuncio, Marca, Modelo, Ano e Link_Anuncio já existiam
// e ficam intactos; os campos novos pedidos pro relatório (loja, cidade, valor,
// etc.) foram só acrescentados à direita.
const CABECALHO_ESTOQUE = [
  "Codigo_Anuncio", "Marca", "Modelo", "Ano", "Link_Anuncio",
  "Tipo_Base", "Versao", "Type", "Id_Admix", "Nome_Revenda", "Rev_DDD",
  "Valor_Anuncio", "Cidade", "Tentativas_Rematch",
];

// Lista de quem recebe o relatório diário por e-mail — cada linha é um
// destinatário; marque Ativo=FALSE (em vez de apagar a linha) pra pausar o
// envio pra alguém sem perder o histórico de quem já esteve na lista.
const CABECALHO_RELATORIO = ["Email", "Ativo"];

const ABA_REMATCH = "Rematch";
const CABECALHO_REMATCH = [
  "Data", "Nome", "Telefone", "Email", "CPF", "DDD_Cliente",
  "Motivo", "Match_Original", "Match_Novo", "Revenda_Nova",
  "Cidade_Nova", "Link_Novo", "Protocolo", "Status_Rematch",
  // Codigo_Novo (15/09, a pedido do Daniel): o Codigo_Anuncio exato do
  // candidato que ganhou aquele rematch — Match_Novo já guardava só um texto
  // ("Marca Modelo Ano"), que não dá pra comparar com precisão de volta
  // contra o estoque. Com o código exato, dá pra nunca mais oferecer, pro
  // MESMO protocolo, um anúncio que ele já tentou antes (ver
  // carregarCodigosJaTentadosPorProtocolo() mais abaixo) — sempre
  // acrescentado à direita, seguindo a mesma convenção de sempre.
  "Codigo_Novo",
];

const STATUS_PENDENTE = "Pendente_RPA";
const STATUS_SEM_MATCH = "Codigo_Sem_Match";
const STATUS_SEM_CODIGO = "Sem_Codigo";
const STATUS_ENVIADO = "Enviado";
const STATUS_ERRO = "Erro_RPA";
// Usado quando o lead foi reenviado pra um ANÚNCIO DIFERENTE via rematch
// automático (o código/anúncio original deu Codigo_Sem_Match ou Erro_RPA).
// Fica registrado separado na planilha só pra você saber que foi um rematch,
// mas conta como "Enviado" em getStats() (dashboard) e no painel Funil.
const STATUS_ENVIADO_REMATCH = "Enviado_Rematch";

// ---------------------------------------------------------------------------
// SETUP — rodar uma vez manualmente
// ---------------------------------------------------------------------------

function configurarPlanilhaV1() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let entrada = ss.getSheetByName(ABA_ENTRADA);
  if (!entrada) {
    entrada = ss.insertSheet(ABA_ENTRADA);
  }
  if (entrada.getLastRow() === 0) {
    entrada.getRange(1, 1, 1, CABECALHO_ENTRADA.length).setValues([CABECALHO_ENTRADA]);
    entrada.setFrozenRows(1);
  }

  const estoque = ss.getSheetByName(ABA_ESTOQUE);
  if (!estoque) {
    const criado = ss.insertSheet(ABA_ESTOQUE);
    criado.getRange(1, 1, 1, CABECALHO_ESTOQUE.length).setValues([CABECALHO_ESTOQUE]);
    criado.setFrozenRows(1);
  }

  let config = ss.getSheetByName(ABA_CONFIG);
  if (!config) {
    config = ss.insertSheet(ABA_CONFIG);
  }
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty("TOKEN");
  if (!token) {
    token = Utilities.getUuid();
    props.setProperty("TOKEN", token);
  }
  // Token separado, só de leitura de estatísticas agregadas (sem PII), pra usar
  // no dashboard público do GitHub Pages sem expor dado de cliente nem dar
  // acesso às ações do robô de RPA.
  let dashToken = props.getProperty("DASH_TOKEN");
  if (!dashToken) {
    dashToken = Utilities.getUuid();
    props.setProperty("DASH_TOKEN", dashToken);
  }
  // Só limpa/recria a aba Config na primeiríssima vez (aba vazia). Rodar essa
  // função de novo depois NÃO apaga chaves que você tenha configurado nela
  // (ex.: Horario_Relatorio) — só garante TOKEN/DASH_TOKEN atualizados.
  if (config.getLastRow() === 0) {
    config.getRange(1, 1, 4, 2).setValues([
      ["Chave", "Valor"],
      ["TOKEN", token],
      ["DASH_TOKEN", dashToken],
      ["Atualizado em", new Date()],
    ]);
  } else {
    escreverConfigValor("TOKEN", token);
    escreverConfigValor("DASH_TOKEN", dashToken);
    escreverConfigValor("Atualizado em", new Date());
  }

  // Configuração do relatório diário por e-mail — só preenche um valor padrão
  // se a chave ainda não existir (nunca sobrescreve um horário que você já
  // tenha ajustado na planilha).
  if (!lerConfigValor("Horario_Relatorio")) {
    escreverConfigValor("Horario_Relatorio", "08:00");
  }
  if (!lerConfigValor("Ultimo_Envio_Relatorio")) {
    escreverConfigValor("Ultimo_Envio_Relatorio", "");
  }

  let relatorio = ss.getSheetByName(ABA_RELATORIO);
  if (!relatorio) {
    relatorio = ss.insertSheet(ABA_RELATORIO);
    relatorio.getRange(1, 1, 1, CABECALHO_RELATORIO.length).setValues([CABECALHO_RELATORIO]);
    relatorio.getRange(2, 1, 1, 2).setValues([["daniel.silva@usadosbr.com", true]]);
    relatorio.setFrozenRows(1);
  }

  SpreadsheetApp.getUi().alert(
    "Planilha configurada.\n\nAba Entrada, Config e Relatorio_Destinatarios prontas.\n" +
    "Confirme os cabeçalhos da aba Estoque_base_Dados e rode instalarGatilho() em seguida."
  );
}

// Lê um valor da aba Config pela chave (coluna A), procurando na coluna B.
// Devolve `padrao` (undefined se não passado) se a chave não existir ainda.
function lerConfigValor(chave, padrao) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const config = ss.getSheetByName(ABA_CONFIG);
  if (!config) return padrao;
  const lastRow = config.getLastRow();
  if (lastRow < 2) return padrao;
  const dados = config.getRange(2, 1, lastRow - 1, 2).getValues();
  for (let i = 0; i < dados.length; i++) {
    if (String(dados[i][0]).trim() === chave) return dados[i][1];
  }
  return padrao;
}

// Escreve um valor na aba Config pela chave — atualiza a linha se a chave já
// existir, ou acrescenta uma linha nova no final se ainda não existir. Nunca
// mexe nas outras linhas.
function escreverConfigValor(chave, valor) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const config = ss.getSheetByName(ABA_CONFIG);
  if (!config) return;
  const lastRow = config.getLastRow();
  const dados = lastRow >= 2 ? config.getRange(2, 1, lastRow - 1, 1).getValues() : [];
  for (let i = 0; i < dados.length; i++) {
    if (String(dados[i][0]).trim() === chave) {
      config.getRange(i + 2, 2).setValue(valor);
      return;
    }
  }
  config.getRange(lastRow + 1, 1, 1, 2).setValues([[chave, valor]]);
}

// Reescreve SÓ a linha 1 (cabeçalho) da aba Entrada com as colunas atuais —
// não toca em nenhuma linha de dado já existente. Rode uma vez depois de subir
// esta versão do Code.gs, se a aba Entrada já existia com o cabeçalho antigo
// (16 colunas, sem os campos de loja/cidade/valor etc.).
function atualizarCabecalhoEntrada() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  entrada.getRange(1, 1, 1, CABECALHO_ENTRADA.length).setValues([CABECALHO_ENTRADA]);
  SpreadsheetApp.getUi().alert(
    "Cabeçalho da aba Entrada atualizado (" + CABECALHO_ENTRADA.length + " colunas). " +
    "Nenhuma linha de dado foi alterada."
  );
}

// Mesma ideia, mas pra aba Estoque_base_Dados.
function atualizarCabecalhoEstoque() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const estoque = ss.getSheetByName(ABA_ESTOQUE);
  estoque.getRange(1, 1, 1, CABECALHO_ESTOQUE.length).setValues([CABECALHO_ESTOQUE]);
  SpreadsheetApp.getUi().alert(
    "Cabeçalho da aba Estoque_base_Dados atualizado (" + CABECALHO_ESTOQUE.length + " colunas). " +
    "Nenhuma linha de dado foi alterada."
  );
}

function instalarGatilho() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "aoMudarPlanilha") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("aoMudarPlanilha").forSpreadsheet(ss).onChange().create();
  SpreadsheetApp.getUi().alert("Gatilho onChange instalado.");
}

// ---------------------------------------------------------------------------
// PROCESSAMENTO
// ---------------------------------------------------------------------------

function aoMudarPlanilha(e) {
  processarPendentes();
}

// Roda manualmente ou via gatilho: processa todas as linhas da aba Entrada
// que ainda não têm Status preenchido.
function processarPendentes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  if (!entrada) return;

  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return;

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  const estoqueMapa = carregarEstoque();

  const protocolosExistentes = {};
  dados.forEach(function (linha) {
    const p = linha[COL.PROTOCOLO - 1];
    if (p) protocolosExistentes[p] = true;
  });

  dados.forEach(function (linha, idx) {
    const numeroLinha = idx + 2;
    const statusAtual = linha[COL.STATUS - 1];
    if (statusAtual) return; // já processado

    processarLinha(entrada, numeroLinha, linha, estoqueMapa, protocolosExistentes);
  });
}

// Bug de dados real, achado em produção em 17/09 (relatado pelo Daniel com um
// caso concreto — anúncio 828899, Honda XRE 300, Belo Horizonte, marcado
// Erro_RPA embora estivesse ativo): o site usadosbr.com renomeou o segmento
// de categoria das motos na URL, de "usadosbr.com/motos/..." pra
// "usadosbr.com/motos-e-quadriciclos/..." (o resto do link — marca, modelo,
// ID do anúncio, slug — não muda nada). O processo que alimenta
// Link_Anuncio em Estoque_base_Dados é externo, fora do nosso controle
// (mesma categoria de "dado vindo de fora" do bug do valor aprovado em
// simulacoes_site, 15/09), e nunca foi atualizado pra esse rename: no
// export mais recente do Daniel, **100% dos ~9.468 anúncios de moto em
// estoque usam o prefixo antigo "motos/"** (zero linhas com o prefixo novo).
// Um link com o prefixo antigo não abre mais o anúncio específico —
// redireciona pra página de busca — e o robô de RPA não tem como diferenciar
// isso de um anúncio removido/vendido de verdade, então marca Erro_RPA
// mesmo quando o anúncio segue ativo. Corrigido normalizando o link no
// momento em que é lido de Estoque_base_Dados (nunca na origem, que está
// fora do nosso alcance) — o replace só age quando encontra o prefixo
// antigo, então não quebra nada se um dia a fonte for corrigida lá.
function normalizarLinkAnuncio(link) {
  return String(link || "").replace("usadosbr.com/motos/", "usadosbr.com/motos-e-quadriciclos/");
}

function carregarEstoque() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const estoque = ss.getSheetByName(ABA_ESTOQUE);
  const mapa = {};
  if (!estoque) return mapa;
  const lastRow = estoque.getLastRow();
  if (lastRow < 2) return mapa;
  const dados = estoque.getRange(2, 1, lastRow - 1, CABECALHO_ESTOQUE.length).getValues();
  dados.forEach(function (linha) {
    const codigo = String(linha[0]).trim();
    if (!codigo) return;
    mapa[codigo] = {
      marca: linha[1],
      modelo: linha[2],
      ano: linha[3],
      link: normalizarLinkAnuncio(linha[4]),
      tipoBase: linha[5],
      versao: linha[6],
      type: linha[7],
      idAdmix: linha[8],
      nomeRevenda: linha[9],
      revDDD: linha[10],
      valorAnuncio: linha[11],
      cidade: linha[12],
    };
  });
  return mapa;
}

function processarLinha(entrada, numeroLinha, linha, estoqueMapa, protocolosExistentes) {
  const mensagem = String(linha[COL.MENSAGEM - 1] || "");
  const telefone = String(linha[COL.TELEFONE - 1] || "");
  let nome = String(linha[COL.NOME - 1] || "");
  let email = String(linha[COL.EMAIL - 1] || "");
  let cpf = String(linha[COL.CPF - 1] || "");
  let codigo = String(linha[COL.CODIGO_ANUNCIO - 1] || "").trim();

  if (mensagem) {
    // 24/09: além de nome vazio, também troca nome que é só número de
    // telefone (cliente sem nome no perfil do WhatsApp — o SendPulse manda o
    // telefone no lugar, e o RPA dá Erro_RPA). Ver nomeInvalidoParaRPA().
    if (nomeInvalidoParaRPA(nome)) {
      const nomeExtraido = extrairNomeDaMensagem(mensagem);
      if (nomeExtraido) nome = nomeExtraido;
    }
    if (!email) {
      const emailMatch = mensagem.match(/email:\s*([^\s,]+)/i);
      if (emailMatch) email = emailMatch[1].trim();
    }
    if (!cpf) {
      const cpfMatch = mensagem.match(/CPF:\s*([0-9]+)/i);
      if (cpfMatch) cpf = cpfMatch[1].trim();
    }
    if (!codigo) {
      const codigoMatch = mensagem.match(/c[oó]digo:?\s*(\d+)/i);
      if (codigoMatch) codigo = codigoMatch[1].trim();
    }
  }

  let marca = "", modelo = "", ano = "", link = "";
  let tipoBase = "", versao = "", type = "", idAdmix = "";
  let nomeRevenda = "", revDDD = "", valorAnuncio = "", cidade = "";
  let status;

  if (codigo && estoqueMapa[codigo]) {
    const info = estoqueMapa[codigo];
    marca = info.marca; modelo = info.modelo; ano = info.ano; link = info.link;
    tipoBase = info.tipoBase; versao = info.versao; type = info.type; idAdmix = info.idAdmix;
    nomeRevenda = info.nomeRevenda; revDDD = info.revDDD; valorAnuncio = info.valorAnuncio; cidade = info.cidade;
    status = STATUS_PENDENTE;
  } else if (codigo) {
    status = STATUS_SEM_MATCH; // veio com código mas não achamos no estoque
  } else {
    status = STATUS_SEM_CODIGO; // sem código na mensagem — vai só pro atendimento IA / dashboard
  }

  const telLimpo = telefone.replace(/\D/g, "");
  const tel8 = telLimpo.slice(-8);
  const hoje = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd");
  const protocolo = tel8 + (codigo || "SC") + hoje;

  if (protocolosExistentes[protocolo]) {
    status = STATUS_ENVIADO; // já existe um igual processado antes — evita reenviar
  } else {
    protocolosExistentes[protocolo] = true;
  }

  entrada.getRange(numeroLinha, COL.NOME).setValue(nome);
  entrada.getRange(numeroLinha, COL.EMAIL).setValue(email);
  // CORREÇÃO CPF: trava a célula em "Texto simples" ANTES de escrever, senão o
  // Sheets às vezes detecta o conteúdo como número e come o zero à esquerda
  // (ex.: 01234567890 vira 1234567890).
  entrada.getRange(numeroLinha, COL.CPF).setNumberFormat("@").setValue(cpf);
  entrada.getRange(numeroLinha, COL.CODIGO_ANUNCIO).setValue(codigo);
  entrada.getRange(numeroLinha, COL.MARCA).setValue(marca);
  entrada.getRange(numeroLinha, COL.MODELO).setValue(modelo);
  entrada.getRange(numeroLinha, COL.ANO).setValue(ano);
  entrada.getRange(numeroLinha, COL.LINK_ANUNCIO).setValue(link);
  entrada.getRange(numeroLinha, COL.STATUS).setValue(status);
  // CORREÇÃO PROTOCOLO (achado ao investigar export de CSV pro Daniel em
  // 15/09): protocolo é tel8+codigo+data, uma string só de dígitos com até 24
  // caracteres. Sem travar em "Texto simples" ANTES de escrever, o Sheets
  // detecta como número — e número de 24 dígitos estoura a precisão de ponto
  // flutuante (só é exata até ~16 dígitos), arredondando os últimos dígitos
  // silenciosamente. Isso pode fazer dois protocolos diferentes virarem o
  // "mesmo" número arredondado (falso duplicado, lead descartado por engano)
  // ou o valor virar notação científica, quebrando qualquer comparação exata
  // de protocolo (rematch individual, detecção de duplicado). Mesma correção
  // que já existia pro CPF logo abaixo.
  entrada.getRange(numeroLinha, COL.PROTOCOLO).setNumberFormat("@").setValue(protocolo);
  entrada.getRange(numeroLinha, COL.TIPO_BASE).setValue(tipoBase);
  entrada.getRange(numeroLinha, COL.VERSAO).setValue(versao);
  entrada.getRange(numeroLinha, COL.TYPE).setValue(type);
  entrada.getRange(numeroLinha, COL.ID_ADMIX).setValue(idAdmix);
  entrada.getRange(numeroLinha, COL.NOME_REVENDA).setValue(nomeRevenda);
  entrada.getRange(numeroLinha, COL.REV_DDD).setValue(revDDD);
  entrada.getRange(numeroLinha, COL.VALOR_ANUNCIO).setValue(valorAnuncio);
  entrada.getRange(numeroLinha, COL.CIDADE).setValue(cidade);
  // Carimba Tipo_Veiculo (MOTO.COM.BR x USADOSBR) já na entrada do lead — ver
  // comentário completo em classificarTipoVeiculo/carimbarTipoVeiculo.
  carimbarTipoVeiculo(entrada, numeroLinha, marca, link, "");
}

// ---------------------------------------------------------------------------
// WEB APP — usado pelo robô de RPA (GitHub Actions) e pelo dashboard
// ---------------------------------------------------------------------------

function checarToken(e) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty("TOKEN");
  return e.parameter.token && e.parameter.token === token;
}

function checarTokenDashboard(e) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty("DASH_TOKEN");
  return e.parameter.token && e.parameter.token === token;
}

function doGet(e) {
  const acao = e.parameter.action;

  // getStats usa um token separado (DASH_TOKEN), de baixo privilégio: só
  // números agregados e uma lista de leads SEM PII (sem nome/e-mail/telefone/
  // protocolo). É o único endpoint seguro pra chamar de dentro do dashboard
  // público (o código-fonte da página é público).
  if (acao === "getStats") {
    if (!checarTokenDashboard(e)) {
      return ContentService.createTextOutput(JSON.stringify({ erro: "token inválido" }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify(getStats()))
      .setMimeType(ContentService.MimeType.JSON);
  }

  // Lojas prioritárias (08/12/2026): leitura do cadastro/histórico e busca de
  // dados da loja pelo ID -- mesmo DASH_TOKEN do getStats (ver PrioridadeLojas.gs).
  if (acao === "getPrioridade" || acao === "buscarLojaPrio") {
    if (!checarTokenDashboard(e)) {
      return ContentService.createTextOutput(JSON.stringify({ sucesso: false, erro: "token inválido" }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const respostaPrio = acao === "getPrioridade" ? getPrioridade_() : buscarLojaPrio_(e);
    return ContentService.createTextOutput(JSON.stringify(respostaPrio))
      .setMimeType(ContentService.MimeType.JSON);
  }

  if (!checarToken(e)) {
    return ContentService.createTextOutput(JSON.stringify({ erro: "token inválido" }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  if (acao === "getPendentes") {
    return ContentService.createTextOutput(JSON.stringify(getPendentes()))
      .setMimeType(ContentService.MimeType.JSON);
  }

  return ContentService.createTextOutput(JSON.stringify({ erro: "ação desconhecida" }))
    .setMimeType(ContentService.MimeType.JSON);
}

// Lê a aba Relatorio_Destinatarios e devolve só os e-mails com Ativo=TRUE.
// Usado pelo relatório diário (enviarRelatorioDiario), que roda dentro do
// próprio Apps Script — não precisa de HTTP nem de token, é tudo no mesmo
// script.
function listarDestinatariosAtivos() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const aba = ss.getSheetByName(ABA_RELATORIO);
  const destinatarios = [];
  if (!aba) return destinatarios;
  const lastRow = aba.getLastRow();
  if (lastRow < 2) return destinatarios;
  aba.getRange(2, 1, lastRow - 1, 2).getValues().forEach(function (linha) {
    const email = String(linha[0] || "").trim();
    const ativo = linha[1] === true || String(linha[1]).toLowerCase() === "true";
    if (email && ativo) destinatarios.push(email);
  });
  return destinatarios;
}

// Agrupa o valor do anúncio numa faixa de preço, pra montar o "perfil de valor"
// pedido no dashboard sem precisar expor o valor exato lead a lead (embora o
// valor exato também vá no array `detalhe`, que já não tem nenhum dado pessoal
// do cliente — só do anúncio/loja).
function faixaDeValor(valor) {
  const v = Number(valor) || 0;
  if (!v) return "Sem valor";
  if (v < 30000) return "Até 30 mil";
  if (v < 60000) return "30 a 60 mil";
  if (v < 100000) return "60 a 100 mil";
  if (v < 150000) return "100 a 150 mil";
  return "Acima de 150 mil";
}

// Normaliza um ID de loja pra comparar Id_Admix (Entrada/Estoque_base_Dados)
// com a coluna B da aba lojas_Credicarro sem cair no mesmo problema do CPF
// (texto vs número, espaço nas pontas etc.) — sempre string, sempre trim.
function normalizarIdLoja(v) {
  return String(v === undefined || v === null ? "" : v).trim();
}

// Lê a aba "lojas_Credicarro" (coluna B = ID de registro da loja) e devolve um
// Set com os IDs credenciados. Se a aba ainda não existir (ou estiver vazia),
// devolve um Set vazio — nenhuma loja marcada como Credicarro — em vez de
// quebrar getStats().
function carregarIdsCredicarro() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const aba = ss.getSheetByName(ABA_LOJAS_CREDICARRO);
  const ids = new Set();
  if (!aba) return ids;
  const lastRow = aba.getLastRow();
  if (lastRow < 2) return ids;
  aba.getRange(2, 2, lastRow - 1, 1).getValues().forEach(function (linha) {
    const id = normalizarIdLoja(linha[0]);
    if (id) ids.add(id);
  });
  return ids;
}

// Lê a aba "Rematch" (só a coluna Data — nunca nome/telefone/e-mail/CPF, que
// também moram nessa aba) e devolve a contagem de tentativas de rematch por
// dia (yyyy-MM-dd), pro gráfico "Rematches automáticos" da Visão geral. Conta
// toda tentativa automática registrada (uma linha = uma tentativa), não só as
// que já voltaram confirmadas como "Enviado_Rematch" na Entrada.
function carregarRematchesPorDia() {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  const porDia = {};
  if (lastRow < 2) return porDia;
  aba.getRange(2, COL_REMATCH.DATA, lastRow - 1, 1).getValues().forEach(function (linha) {
    const data = linha[0];
    let diaChave = "";
    if (data instanceof Date) {
      diaChave = Utilities.formatDate(data, Session.getScriptTimeZone(), "yyyy-MM-dd");
    } else if (data) {
      diaChave = String(data).slice(0, 10);
    }
    if (diaChave) porDia[diaChave] = (porDia[diaChave] || 0) + 1;
  });
  return porDia;
}

// Faixa etária do veículo, a pedido do Daniel (23/09): "alguns clientes
// pesquisam carros muito antigos... corremos o risco do cliente ter o
// anúncio vendido e não ter possibilidade de rematch". Buckets fixos por
// década/período (ele escolheu "só separar por década/ano específico" em vez
// de faixas relativas ao ano atual) — nunca reclassificado depois, sempre
// calculado na hora a partir do campo Ano (que já vem de Estoque_base_Dados),
// tanto pro lead (em getStats) quanto pro estoque (abaixo).
function faixaAnoVeiculo(ano) {
  const n = parseInt(ano, 10);
  if (!n || isNaN(n) || n < 1900) return "-"; // sem ano válido pra classificar
  if (n >= 2020) return "2020+";
  if (n >= 2015) return "2015-2019";
  if (n >= 2010) return "2010-2014";
  return "Antes de 2010";
}

// Conta quantos anúncios EXISTEM HOJE no estoque em cada faixa etária — é o
// "estoque disponível" que o dashboard cruza com os leads recebidos por
// faixa, pra sinalizar onde o risco de "vendeu e não sobrou candidato pro
// rematch" é maior (faixa com muitos leads e pouco estoque disponível). Lê só
// a coluna Ano (D, 4ª) de Estoque_base_Dados — nunca o resto da linha — pra
// não pagar o custo de montar o array completo (146 mil linhas) só pra contar.
function contarEstoquePorFaixaAno() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const estoque = ss.getSheetByName(ABA_ESTOQUE);
  const resultado = {};
  if (!estoque) return resultado;
  const lastRow = estoque.getLastRow();
  if (lastRow < 2) return resultado;
  estoque.getRange(2, 4, lastRow - 1, 1).getValues().forEach(function (linha) {
    const faixa = faixaAnoVeiculo(linha[0]);
    resultado[faixa] = (resultado[faixa] || 0) + 1;
  });
  return resultado;
}

// Estatísticas agregadas pro dashboard público — nunca inclui nome, e-mail,
// telefone, CPF ou protocolo. O array `detalhe` traz um registro por lead só
// com dados do ANÚNCIO/LOJA (marca, modelo, loja, cidade, valor, status, dia,
// e agora também se é loja Credicarro), pra alimentar os filtros e a
// exportação de CSV direto no navegador de quem abre o dashboard, sem precisar
// expor dado de cliente.
function getStats() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) {
    return {
      total: 0, comCodigo: 0, porStatus: {}, porDia: {},
      porLoja: {}, porCidade: {}, porFaixaValor: {}, detalhe: [],
      porRematchDia: carregarRematchesPorDia(),
      estoquePorFaixaAno: contarEstoquePorFaixaAno(),
      site: getStatsSite(),
    };
  }

  const idsCredicarro = carregarIdsCredicarro();
  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  const porStatus = {};
  const porDia = {};
  const porLoja = {};
  const porCidade = {};
  const porFaixaValor = {};
  const detalhe = [];
  let comCodigo = 0;

  dados.forEach(function (linha) {
    const codigo = linha[COL.CODIGO_ANUNCIO - 1];
    if (codigo) comCodigo++;

    // Normaliza Enviado_Rematch -> Enviado pro dashboard público e pro painel
    // Funil: pra quem olha os números agregados, um rematch bem-sucedido É um
    // lead enviado (só na aba Entrada da planilha que fica registrado como
    // "Enviado_Rematch", pra você saber que houve troca de anúncio).
    const statusBruto = linha[COL.STATUS - 1] || "Sem status";
    const status = statusBruto === STATUS_ENVIADO_REMATCH ? STATUS_ENVIADO : statusBruto;
    porStatus[status] = (porStatus[status] || 0) + 1;

    const cpfDigitos = String(linha[COL.CPF - 1] || "").replace(/\D/g, "");

    const data = linha[COL.DATA - 1];
    const diaChave = formatarDiaChave(data);
    if (diaChave) porDia[diaChave] = (porDia[diaChave] || 0) + 1;

    const loja = String(linha[COL.NOME_REVENDA - 1] || "").trim();
    if (loja) porLoja[loja] = (porLoja[loja] || 0) + 1;

    const cidade = String(linha[COL.CIDADE - 1] || "").trim();
    if (cidade) porCidade[cidade] = (porCidade[cidade] || 0) + 1;

    const valor = linha[COL.VALOR_ANUNCIO - 1];
    const faixa = faixaDeValor(valor);
    porFaixaValor[faixa] = (porFaixaValor[faixa] || 0) + 1;

    const idAdmix = normalizarIdLoja(linha[COL.ID_ADMIX - 1]);
    const lojaCredicarro = idAdmix !== "" && idsCredicarro.has(idAdmix);

    detalhe.push({
      data: diaChave,
      status: status,
      temCodigo: !!codigo,
      comCpf: cpfDigitos.length === 11,
      marca: linha[COL.MARCA - 1] || "",
      modelo: linha[COL.MODELO - 1] || "",
      ano: linha[COL.ANO - 1] || "",
      tipoBase: linha[COL.TIPO_BASE - 1] || "",
      versao: linha[COL.VERSAO - 1] || "",
      type: linha[COL.TYPE - 1] || "",
      nomeRevenda: loja,
      revDDD: linha[COL.REV_DDD - 1] || "",
      valorAnuncio: valor || "",
      cidade: cidade,
      lojaCredicarro: lojaCredicarro,
      // Loja com prioridade 1 ou 2 ativa (08/12/2026) -- ver PrioridadeLojas.gs.
      lojaPrioritaria: lojaEhPrioritaria_(idAdmix),
      // MOTO.COM.BR x USADOSBR (15/09, a pedido do Daniel) — já vem
      // carimbado da coluna Tipo_Veiculo, nunca calculado aqui na hora.
      tipoVeiculo: String(linha[COL.TIPO_VEICULO - 1] || TIPO_VEICULO_INDEFINIDO).trim() || TIPO_VEICULO_INDEFINIDO,
    });
  });

  return {
    total: dados.length,
    comCodigo: comCodigo,
    porStatus: porStatus,
    porDia: porDia,
    porLoja: porLoja,
    porCidade: porCidade,
    porFaixaValor: porFaixaValor,
    detalhe: detalhe,
    porRematchDia: carregarRematchesPorDia(),
    estoquePorFaixaAno: contarEstoquePorFaixaAno(),
    site: getStatsSite(),
    atualizadoEm: new Date().toISOString(),
  };
}

function doPost(e) {
  const acao = e.parameter.action;

  // refreshMatch/refreshMatchEmMassa (Receptivo) e refreshMatchAtivo/
  // refreshMatchAtivoEmMassa (Ativo, 15/09) -- botões manuais do dashboard --
  // usam o mesmo DASH_TOKEN de baixo privilégio do getStats, não o TOKEN do
  // robô de RPA — o dashboard é uma página pública e estática, então esse
  // token já fica visível no código-fonte de qualquer forma; usar o TOKEN
  // privilegiado aqui exporia ele também, o que seria bem pior. As quatro
  // ações só permitem tentar casar um lead/CPF já travado com um veículo
  // equivalente no estoque — mesmas regras dos respectivos fluxos automáticos.
  // Lojas prioritárias (08/12/2026): salvar cadastro, ON/OFF e chave geral.
  if (acao === "salvarPrioridade") {
    if (!checarTokenDashboard(e)) {
      return ContentService.createTextOutput(JSON.stringify({ sucesso: false, erro: "token inválido" }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify(salvarPrioridade_(e)))
      .setMimeType(ContentService.MimeType.JSON);
  }

  if (acao === "refreshMatch" || acao === "refreshMatchEmMassa" || acao === "refreshMatchAtivo" || acao === "refreshMatchAtivoEmMassa") {
    if (!checarTokenDashboard(e)) {
      return ContentService.createTextOutput(JSON.stringify({ sucesso: false, erro: "token inválido" }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    let resultado;
    if (acao === "refreshMatch") resultado = refreshMatchManual(e.parameter.protocolo);
    // 4º argumento (08/12/2026): período escolhido no dashboard (dias / de / ate) -- ver TravaPeriodoMassa.gs
    else if (acao === "refreshMatchEmMassa") resultado = refreshMatchEmMassa(e.parameter.plataforma, e.parameter.rangeAno, e.parameter.offset, e.parameter);
    else if (acao === "refreshMatchAtivo") resultado = refreshMatchAtivoManual(e.parameter.cpf);
    else resultado = refreshMatchAtivoEmMassa(e.parameter.offset);
    return ContentService.createTextOutput(JSON.stringify(resultado))
      .setMimeType(ContentService.MimeType.JSON);
  }

  if (!checarToken(e)) {
    return ContentService.createTextOutput(JSON.stringify({ erro: "token inválido" }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  const protocolo = e.parameter.protocolo;

  if (acao === "marcarEnviado") {
    marcarStatus(protocolo, STATUS_ENVIADO);
    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  if (acao === "marcarErro") {
    marcarStatus(protocolo, STATUS_ERRO);
    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  return ContentService.createTextOutput(JSON.stringify({ erro: "ação desconhecida" }))
    .setMimeType(ContentService.MimeType.JSON);
}

function getPendentes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return [];

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  const resultado = [];
  dados.forEach(function (linha) {
    if (linha[COL.STATUS - 1] !== STATUS_PENDENTE) return;
    resultado.push({
      protocolo: linha[COL.PROTOCOLO - 1],
      // Rede de segurança (24/09): nunca manda pro robô um nome só com
      // número — ver nomeParaRPA().
      nome: nomeParaRPA(linha[COL.NOME - 1], linha[COL.MENSAGEM - 1]),
      email: linha[COL.EMAIL - 1],
      telefone: linha[COL.TELEFONE - 1],
      link: linha[COL.LINK_ANUNCIO - 1],
    });
  });
  return resultado;
}

function marcarStatus(protocolo, status) {
  if (!protocolo) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return;
  const protocolos = entrada.getRange(2, COL.PROTOCOLO, lastRow - 1, 1).getValues();
  for (let i = 0; i < protocolos.length; i++) {
    if (String(protocolos[i][0]).trim() === String(protocolo).trim()) {
      const numeroLinha = i + 2;
      // Se esse protocolo tem um rematch em aberto (Status_Rematch = "Pendente"
      // na aba Rematch), esse retorno do robô é sobre o ANÚNCIO NOVO, não o
      // original — então grava Enviado_Rematch (ou mantém Erro_RPA) em vez de
      // Enviado, e fecha o registro na aba Rematch.
      let statusFinal = status;
      if (status === STATUS_ENVIADO && rematchEmAberto(protocolo)) {
        statusFinal = STATUS_ENVIADO_REMATCH;
        atualizarStatusRematch(protocolo, "Enviado");
      } else if (status === STATUS_ERRO && rematchEmAberto(protocolo)) {
        atualizarStatusRematch(protocolo, "Erro");
      }
      entrada.getRange(numeroLinha, COL.STATUS).setValue(statusFinal);
      entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).setValue(new Date());
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// UTILITÁRIO DE TESTE — rodar manualmente quando quiser reprocessar uma linha
// da aba Entrada do zero (limpa Status/Protocolo/Data_Envio_RPA e corrige o
// e-mail, depois chama processarPendentes de novo). Existe só pra não
// depender de editar célula por célula na mão, o que já causou linha
// desalinhada/e-mail trocado por telefone em testes anteriores.
// Ajuste NUMERO_LINHA e EMAIL_CORRETO antes de rodar, se precisar.
// ---------------------------------------------------------------------------
function repararLinhaTeste() {
  const NUMERO_LINHA = 3; // linha 3 da aba Entrada (a que tem o protocolo 48308713TESTE00120260906)
  const EMAIL_CORRETO = "daniel.silva@usadosbr.com";

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  entrada.getRange(NUMERO_LINHA, COL.EMAIL).setValue(EMAIL_CORRETO);
  entrada.getRange(NUMERO_LINHA, COL.STATUS).clearContent();
  entrada.getRange(NUMERO_LINHA, COL.PROTOCOLO).clearContent();
  entrada.getRange(NUMERO_LINHA, COL.DATA_ENVIO_RPA).clearContent();

  processarPendentes();

  // O alert() só funciona quando a Sheets tem uma UI ativa na hora da chamada
  // (varia conforme a forma que você roda a função pelo editor). Envolvemos
  // em try/catch pra nunca aparecer como "erro" no registro — o que importa
  // (corrigir e reprocessar a linha) já rodou nas linhas acima.
  try {
    SpreadsheetApp.getUi().alert(
      "Linha " + NUMERO_LINHA + " corrigida (e-mail = " + EMAIL_CORRETO + ") e reprocessada.\n" +
      "Confira o novo Status na coluna N."
    );
  } catch (err) {
    Logger.log("Linha " + NUMERO_LINHA + " corrigida e reprocessada (alerta de UI indisponível neste contexto).");
  }
}

// ---------------------------------------------------------------------------
// RELATÓRIO DIÁRIO POR E-MAIL — mês atual + dia anterior
//
// Roda inteiro dentro do Apps Script, sem precisar de GitHub Actions nem de
// senha de app: MailApp.sendEmail envia usando a própria conta Google que tem
// esta planilha (a mesma que autorizou o script), e a conversão de HTML pra
// PDF usa o conversor nativo do Utilities — nenhuma credencial nova.
//
// instalarGatilhoRelatorio() cria um gatilho que roda a cada 15 min, mas
// enviarRelatorioDiario() só realmente monta e manda o e-mail quando já
// passou do horário configurado (Config > Horario_Relatorio) e ainda não foi
// enviado hoje (Config > Ultimo_Envio_Relatorio) — então rodar de 15 em 15
// min nunca manda relatório duplicado.
// ---------------------------------------------------------------------------

function instalarGatilhoRelatorio() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "enviarRelatorioDiario") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("enviarRelatorioDiario").timeBased().everyMinutes(15).create();
  try {
    SpreadsheetApp.getUi().alert(
      "Gatilho do relatório diário instalado.\n\n" +
      "Roda a cada 15 min, mas só envia de fato no horário configurado em " +
      "Config > Horario_Relatorio (uma vez por dia). Pra mudar o horário, edite " +
      "só essa célula — não precisa reinstalar o gatilho."
    );
  } catch (err) {
    Logger.log("Gatilho do relatório diário instalado.");
  }
}

function minutosDoDia(hhmm) {
  const partes = String(hhmm || "00:00").split(":").map(Number);
  return (partes[0] || 0) * 60 + (partes[1] || 0);
}

function enviarRelatorioDiario() {
  const destinatarios = listarDestinatariosAtivos();
  if (destinatarios.length === 0) {
    Logger.log("Relatório diário: nenhum destinatário ativo em Relatorio_Destinatarios. Nada a fazer.");
    return;
  }

  const fuso = Session.getScriptTimeZone();
  const hoje = Utilities.formatDate(new Date(), fuso, "yyyy-MM-dd");
  const ultimoEnvio = String(lerConfigValor("Ultimo_Envio_Relatorio", "")).slice(0, 10);
  if (ultimoEnvio === hoje) {
    Logger.log("Relatório diário: hoje (" + hoje + ") já foi enviado.");
    return;
  }

  const horario = String(lerConfigValor("Horario_Relatorio", "08:00")).trim();
  const agora = Utilities.formatDate(new Date(), fuso, "HH:mm");
  if (minutosDoDia(agora) < minutosDoDia(horario)) {
    Logger.log("Relatório diário: ainda não chegou o horário configurado (" + horario + "); agora são " + agora + ".");
    return;
  }

  const stats = getStats();
  const detalhe = stats.detalhe || [];
  const ontem = Utilities.formatDate(new Date(Date.now() - 24 * 60 * 60 * 1000), fuso, "yyyy-MM-dd");
  const mesAtual = hoje.slice(0, 7);

  const doMes = detalhe.filter(function (r) { return String(r.data || "").slice(0, 7) === mesAtual; });
  const doDia = detalhe.filter(function (r) { return r.data === ontem; });

  const html = montarHtmlRelatorio({
    dataRelatorio: Utilities.formatDate(new Date(), fuso, "dd/MM/yyyy HH:mm"),
    mesLabel: mesAtual,
    diaLabel: ontem,
    mes: agregarParaRelatorio(doMes),
    dia: agregarParaRelatorio(doDia),
  });

  const pdf = Utilities.newBlob(html, "text/html", "relatorio.html")
    .getAs("application/pdf")
    .setName("relatorio-gringo-" + hoje + ".pdf");

  MailApp.sendEmail({
    to: destinatarios.join(","),
    subject: "Relatório diário Gringo × usadosbr — " + hoje,
    body: "Segue em anexo o relatório diário (resumo do mês atual e visão do dia anterior). Este e-mail é gerado automaticamente.",
    attachments: [pdf],
    name: "Gringo × usadosbr",
  });

  escreverConfigValor("Ultimo_Envio_Relatorio", hoje);
  Logger.log("Relatório diário enviado para: " + destinatarios.join(", "));
}

function agregarParaRelatorio(linhas) {
  const total = linhas.length;
  const comCodigo = linhas.filter(function (r) { return r.temCodigo; }).length;
  let valorTotal = 0;
  const porLoja = {};
  const porCidade = {};
  linhas.forEach(function (r) {
    valorTotal += Number(r.valorAnuncio) || 0;
    if (r.nomeRevenda) porLoja[r.nomeRevenda] = (porLoja[r.nomeRevenda] || 0) + 1;
    if (r.cidade) porCidade[r.cidade] = (porCidade[r.cidade] || 0) + 1;
  });
  return {
    total: total,
    comCodigo: comCodigo,
    pctMatch: total ? Math.round((comCodigo / total) * 100) : 0,
    valorTotal: valorTotal,
    topLojas: topNObj(porLoja, 5),
    topCidades: topNObj(porCidade, 5),
  };
}

function topNObj(obj, n) {
  return Object.entries(obj).sort(function (a, b) { return b[1] - a[1]; }).slice(0, n);
}

function formatarMoedaBr(v) {
  return (Number(v) || 0).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
}

function linhasTabelaHtml(pares, rotuloVazio) {
  if (!pares.length) {
    return '<tr><td colspan="2" style="padding:5px 8px;color:#7f9db4;">' + rotuloVazio + "</td></tr>";
  }
  return pares
    .map(function (par) {
      return (
        '<tr><td style="padding:5px 8px;border-bottom:1px solid #24384a;">' + par[0] +
        '</td><td style="padding:5px 8px;text-align:right;border-bottom:1px solid #24384a;">' + par[1] +
        "</td></tr>"
      );
    })
    .join("");
}

function blocoResumoHtml(titulo, r) {
  return (
    '<h2 style="margin:22px 0 8px;font-size:16px;color:#eaf3fb;">' + titulo + "</h2>" +
    '<table style="border-collapse:collapse;margin-bottom:10px;">' +
    '<tr><td style="padding:3px 10px 3px 0;color:#7f9db4;font-size:13px;">Total de leads</td>' +
    '<td style="padding:3px 0;font-weight:bold;font-size:15px;">' + r.total + "</td></tr>" +
    '<tr><td style="padding:3px 10px 3px 0;color:#7f9db4;font-size:13px;">Com match (código bateu)</td>' +
    '<td style="padding:3px 0;font-weight:bold;font-size:15px;color:#1f9d51;">' + r.comCodigo + " (" + r.pctMatch + "%)</td></tr>" +
    '<tr><td style="padding:3px 10px 3px 0;color:#7f9db4;font-size:13px;">Valor total em anúncios</td>' +
    '<td style="padding:3px 0;font-weight:bold;font-size:15px;color:#b58900;">R$ ' + formatarMoedaBr(r.valorTotal) + "</td></tr>" +
    "</table>" +
    '<table style="border-collapse:collapse;width:100%;"><tr>' +
    '<td style="vertical-align:top;width:50%;"><table style="border-collapse:collapse;min-width:200px;">' +
    '<tr><th style="text-align:left;padding:3px 8px;color:#7f9db4;font-size:11px;">TOP LOJAS</th><th></th></tr>' +
    linhasTabelaHtml(r.topLojas, "Sem dados de loja") +
    "</table></td>" +
    '<td style="vertical-align:top;width:50%;"><table style="border-collapse:collapse;min-width:200px;">' +
    '<tr><th style="text-align:left;padding:3px 8px;color:#7f9db4;font-size:11px;">TOP CIDADES</th><th></th></tr>' +
    linhasTabelaHtml(r.topCidades, "Sem dados de cidade") +
    "</table></td>" +
    "</tr></table>"
  );
}

function montarHtmlRelatorio(args) {
  return (
    "<!doctype html><html><head><meta charset=\"utf-8\"></head>" +
    '<body style="background:#071726;color:#eaf3fb;font-family:Arial,sans-serif;margin:0;padding:26px;">' +
    '<div style="background:linear-gradient(90deg,#004e87,#39d97a,#ffd500);height:5px;margin:-26px -26px 20px;"></div>' +
    '<h1 style="font-size:20px;margin:0 0 2px;">' +
    '<span style="color:#ffd500;font-weight:bold;">GRINGO</span> × ' +
    '<span style="color:#39d97a;font-weight:bold;">usadosbr</span> — Relatório diário</h1>' +
    '<div style="color:#7f9db4;font-size:12px;margin-bottom:4px;">Gerado em ' + args.dataRelatorio + "</div>" +
    blocoResumoHtml("Resumo do mês atual (" + args.mesLabel + ")", args.mes) +
    blocoResumoHtml("Visão do dia anterior (" + args.diaLabel + ")", args.dia) +
    "</body></html>"
  );
}

// ---------------------------------------------------------------------------
// CORREÇÃO CPF RETROATIVA — rodar uma vez manualmente (ou de novo se suspeitar
// que zeros à esquerda sumiram). Trava a coluna inteira em Texto Simples e
// reconstrói o CPF de cada linha a partir do texto original da Mensagem — só
// reescreve quando o valor salvo está diferente do que dá pra extrair de novo.
// ---------------------------------------------------------------------------
function corrigirCPFsExistentesSemZero() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return "Nada pra corrigir — aba Entrada vazia.";

  entrada.getRange(2, COL.CPF, lastRow - 1, 1).setNumberFormat("@");

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  let corrigidos = 0;

  dados.forEach(function (linha, i) {
    const numeroLinha = i + 2;
    const mensagem = String(linha[COL.MENSAGEM - 1] || "");
    const cpfAtual = String(linha[COL.CPF - 1] || "");
    const cpfMatch = mensagem.match(/CPF:\s*([0-9]+)/i);
    if (!cpfMatch) return;
    const cpfCorreto = cpfMatch[1].trim();
    if (cpfCorreto && cpfCorreto !== cpfAtual) {
      entrada.getRange(numeroLinha, COL.CPF).setNumberFormat("@").setValue(cpfCorreto);
      corrigidos++;
    }
  });

  return "CPFs corrigidos: " + corrigidos + " de " + dados.length + " linhas.";
}

// Utilitário manual (rodar uma vez no editor do Apps Script): corrige o link
// de anúncios de moto já gravados em Entrada com o prefixo antigo
// "usadosbr.com/motos/" (ver normalizarLinkAnuncio() — bug pego em 17/09) e
// devolve pra Pendente_RPA qualquer linha que estava em Erro_RPA só por causa
// desse link quebrado, pro robô tentar de novo com o link corrigido. NÃO mexe
// em Codigo_Sem_Match (nunca teve link) nem em linhas já Enviado/Enviado_Rematch
// (não reabre o que já foi confirmado).
function corrigirLinksMotoExistentes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return "Nada pra corrigir — aba Entrada vazia.";

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  let linksCorrigidos = 0, voltaramPraFila = 0;

  dados.forEach(function (linha, i) {
    const numeroLinha = i + 2;
    const linkAtual = String(linha[COL.LINK_ANUNCIO - 1] || "");
    if (linkAtual.indexOf("usadosbr.com/motos/") === -1) return; // já certo ou sem link

    const linkCorrigido = normalizarLinkAnuncio(linkAtual);
    entrada.getRange(numeroLinha, COL.LINK_ANUNCIO).setValue(linkCorrigido);
    linksCorrigidos++;

    const statusAtual = String(linha[COL.STATUS - 1] || "").trim();
    if (statusAtual === STATUS_ERRO) {
      entrada.getRange(numeroLinha, COL.STATUS).setValue(STATUS_PENDENTE);
      entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).clearContent();
      voltaramPraFila++;
    }
  });

  return "Links de moto corrigidos: " + linksCorrigidos + " (" + voltaramPraFila +
    " estavam em Erro_RPA e voltaram pra Pendente_RPA pro robô tentar de novo com o link certo).";
}

// ---------------------------------------------------------------------------
// NOME SÓ COM NÚMERO → Erro_RPA (24/09)
// Quando o cliente não tem nome no perfil do WhatsApp, o SendPulse grava o
// telefone no campo Nome (ex. "5519971638235"). No export de 24/09, 9 de 9
// leads assim com anúncio batido deram Erro_RPA (0 enviados), contra ~7% nos
// leads com nome normal — o formulário do site não aceita nome só com
// dígitos. O nome real quase sempre está na mensagem ("Sou Eduardo, ...").
// ---------------------------------------------------------------------------

// Nome vazio, "undefined"/"null", ou número (telefone etc.). Nomes com
// emoji, "." ou caracteres especiais NÃO entram aqui — esses o robô já
// envia normalmente (confirmado no export de 24/09).
function nomeInvalidoParaRPA(nome) {
  const n = String(nome || "").trim();
  if (!n) return true;
  if (/^(undefined|null)$/i.test(n)) return true;
  return /\d/.test(n) && /^[\d\s\+\-\(\)\.]+$/.test(n);
}

// "Oi, Usadosbr! Sou Eduardo, email: ..." → "Eduardo". Mesmo padrão de
// extração que processarLinha já usava pra nome vazio.
function extrairNomeDaMensagem(mensagem) {
  const m = String(mensagem || "").match(/Sou\s+([^,\.\n]+)/i);
  if (!m) return "";
  let nome = m[1].trim();
  if (nome.toLowerCase().indexOf(" de ") !== -1) nome = nome.split(" de ")[0].trim();
  return nomeInvalidoParaRPA(nome) ? "" : nome;
}

// Nome que vai pro robô: o da planilha se for válido; senão o da mensagem;
// senão "Cliente".
function nomeParaRPA(nome, mensagem) {
  if (!nomeInvalidoParaRPA(nome)) return String(nome).trim();
  return extrairNomeDaMensagem(mensagem) || "Cliente";
}

// Utilitário manual (rodar UMA vez no editor do Apps Script): corrige o Nome
// das linhas de Entrada que estão só com número, e volta pra Pendente_RPA as
// que estavam em Erro_RPA, pro robô tentar de novo. Não reabre linhas já
// Enviado/Enviado_Rematch. Idempotente.
function corrigirNomesNumericosExistentes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return "Nada pra corrigir — aba Entrada vazia.";

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  let nomesCorrigidos = 0, voltaramPraFila = 0;

  dados.forEach(function (linha, i) {
    const numeroLinha = i + 2;
    const nomeAtual = String(linha[COL.NOME - 1] || "").trim();
    if (!nomeAtual || !nomeInvalidoParaRPA(nomeAtual)) return;

    const nomeNovo = nomeParaRPA(nomeAtual, linha[COL.MENSAGEM - 1]);
    entrada.getRange(numeroLinha, COL.NOME).setValue(nomeNovo);
    nomesCorrigidos++;

    const statusAtual = String(linha[COL.STATUS - 1] || "").trim();
    if (statusAtual === STATUS_ERRO) {
      entrada.getRange(numeroLinha, COL.STATUS).setValue(STATUS_PENDENTE);
      entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).clearContent();
      voltaramPraFila++;
    }
  });

  return "Nomes corrigidos: " + nomesCorrigidos + " (" + voltaramPraFila +
    " estavam em Erro_RPA e voltaram pra Pendente_RPA).";
}

// Gatilho pra rodar corrigirLinksMotoExistentes() sozinho, de tempos em tempos
// (24/09, a pedido do Daniel). Motivo: o processo de atualizar
// Estoque_base_Dados é manual (ele copia e cola os dados, coluna a coluna, de
// uma aba com query diária pra essa aba estática) — se uma colagem específica
// sair com o link antigo de moto (por qualquer motivo do lado dele: colagem
// parcial, coluna deslocada, etc.), qualquer match/rematch que rodar
// enquanto isso ainda seria protegido por normalizarLinkAnuncio() (aplicado
// na leitura do estoque, nunca deixa um link "usadosbr.com/motos/" entrar em
// Entrada por um match NOVO) — mas uma linha de Entrada de ANTES desse
// processo existir, ou de um instante em que o link ainda não tinha sido
// corrigido na origem, podia continuar com o link velho até alguém lembrar de
// rodar `corrigirLinksMotoExistentes()` manualmente. Esse gatilho elimina
// essa dependência de lembrar — a função é idempotente (rodar de novo sem ter
// nada pra corrigir não faz nada) e leve (só um `replace` de string por
// linha, sem consultar o estoque), segura pra rodar com frequência.
function instalarGatilhoCorrigirLinksMoto() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "corrigirLinksMotoExistentes") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("corrigirLinksMotoExistentes").timeBased().everyMinutes(30).create();
  const resultado = corrigirLinksMotoExistentes();
  return "Gatilho de correção automática do link de moto instalado (a cada 30 min). Primeira rodada: " + resultado;
}

// ---------------------------------------------------------------------------
// PAINEL "Funil" — acompanhamento diário/mensal (mesmo formato da planilha
// manual que o Daniel já usava). Rodar `atualizarFunilDiario` uma vez pra criar
// a aba, e `instalarGatilhoFunil()` uma vez pra deixar atualizando sozinho.
// ---------------------------------------------------------------------------

const FUNIL_ABA = "Funil";
const FUNIL_MESES_PT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function atualizarFunilDiario() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let funil = ss.getSheetByName(FUNIL_ABA);
  if (!funil) funil = ss.insertSheet(FUNIL_ABA);
  funil.clear();
  funil.clearFormats();

  const porDia = funilColetarDadosPorDia();
  const plano = funilMontarPlanoColunas(porDia);

  const linhasLabel = [
    "Etapa Funil / Dia-Mês",
    "Clientes Atendidos",
    "Com código",
    "% Com código",
    "Interações",
    "% Interações",
    "Direcionados Lojas",
    "% Direcionados Lojas",
    "Com CPF",
    "% Com CPF",
    "Pré-aprovados",
    "% Pré-aprovados",
  ];
  const numLinhas = linhasLabel.length;
  const numCols = plano.length + 1;

  const matriz = [];
  for (let r = 0; r < numLinhas; r++) matriz.push(new Array(numCols).fill(""));
  for (let r = 0; r < numLinhas; r++) matriz[r][0] = linhasLabel[r];

  plano.forEach(function (col, idx) {
    const c = idx + 1;
    matriz[0][c] = col.rotulo;
    const dados = col.tipo === "dia" ? porDia[col.chave] : funilAgregarMes(porDia, col.chave);
    if (!dados) return;

    const clientes = dados.clientes;
    matriz[1][c] = clientes;
    matriz[2][c] = dados.comCodigo;
    matriz[3][c] = clientes ? dados.comCodigo / clientes : "";
    matriz[4][c] = clientes; // Interações = Clientes Atendidos, por enquanto
    matriz[5][c] = clientes ? 1 : ""; // % Interações = 100%
    matriz[6][c] = dados.direcionados;
    matriz[7][c] = clientes ? dados.direcionados / clientes : "";
    matriz[8][c] = dados.comCpf;
    matriz[9][c] = clientes ? dados.comCpf / clientes : "";
    // linhas 10 e 11 (Pré-aprovados / %) ficam em branco de propósito — V2.
  });

  if (numCols > 1) {
    funil.getRange(1, 1, numLinhas, numCols).setValues(matriz);
  } else {
    funil.getRange(1, 1, numLinhas, 1).setValues(matriz.map(function (l) { return [l[0]]; }));
  }

  funil.getRange(1, 1, 1, numCols).setBackground("#1F3864").setFontColor("#ffffff").setFontWeight("bold");
  funil.getRange(1, 1, numLinhas, 1).setFontWeight("bold");
  [4, 6, 8, 10, 12].forEach(function (linhaSheet) {
    if (numCols > 1) funil.getRange(linhaSheet, 2, 1, numCols - 1).setNumberFormat("0%");
  });
  plano.forEach(function (col, idx) {
    if (col.tipo === "mes") {
      const c = idx + 2;
      funil.getRange(1, c, numLinhas, 1).setBackground("#eaf3fb");
      funil.getRange(1, c, 1, 1).setBackground("#0f6cb8").setFontColor("#ffffff");
      funil.getRange(2, c, numLinhas - 1, 1).setFontWeight("bold");
    }
  });
  funil.setFrozenColumns(1);
  funil.setFrozenRows(1);
  if (numCols > 1) funil.autoResizeColumns(1, numCols);

  return "Funil atualizado: " + plano.length + " colunas (dias + resumos de mês), gerado em " +
    Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
}

function funilColetarDadosPorDia() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  const porDia = {};
  if (lastRow < 2) return porDia;

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();

  dados.forEach(function (linha) {
    const data = linha[COL.DATA - 1];
    const chave = formatarDiaChave(data);
    if (!chave) return;

    if (!porDia[chave]) porDia[chave] = { clientes: 0, comCodigo: 0, direcionados: 0, comCpf: 0 };
    const d = porDia[chave];
    d.clientes++;

    if (String(linha[COL.MARCA - 1] || "").trim()) d.comCodigo++;
    // Conta Enviado normal e Enviado_Rematch como "direcionado pra loja" — um
    // rematch bem-sucedido também é um lead que chegou numa revenda.
    const statusLinha = linha[COL.STATUS - 1];
    if (statusLinha === STATUS_ENVIADO || statusLinha === STATUS_ENVIADO_REMATCH) d.direcionados++;

    const cpfDigits = String(linha[COL.CPF - 1] || "").replace(/\D/g, "");
    if (cpfDigits.length === 11) d.comCpf++;
  });

  return porDia;
}

function funilMontarPlanoColunas(porDia) {
  const chaves = Object.keys(porDia).sort();
  if (chaves.length === 0) return [];

  const tz = Session.getScriptTimeZone();
  const inicio = new Date(chaves[0] + "T00:00:00");
  const hojeChave = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  const fimChave = chaves[chaves.length - 1] > hojeChave ? chaves[chaves.length - 1] : hojeChave;
  const fim = new Date(fimChave + "T00:00:00");

  const plano = [];
  let mesAtual = null;
  const cursor = new Date(inicio);

  while (cursor <= fim) {
    const chaveDia = Utilities.formatDate(cursor, tz, "yyyy-MM-dd");
    const chaveMes = chaveDia.slice(0, 7);

    if (mesAtual !== null && chaveMes !== mesAtual) {
      plano.push(funilPlanoColunaMes(mesAtual));
    }
    mesAtual = chaveMes;

    plano.push({ tipo: "dia", chave: chaveDia, rotulo: Utilities.formatDate(cursor, tz, "dd/MM/yyyy") });
    cursor.setDate(cursor.getDate() + 1);
  }
  if (mesAtual !== null) plano.push(funilPlanoColunaMes(mesAtual));

  return plano;
}

function funilPlanoColunaMes(chaveMes) {
  const partes = chaveMes.split("-");
  const rotuloMes = FUNIL_MESES_PT[Number(partes[1]) - 1] + "_" + partes[0].slice(2);
  return { tipo: "mes", chave: chaveMes, rotulo: rotuloMes };
}

function funilAgregarMes(porDia, chaveMes) {
  const agg = { clientes: 0, comCodigo: 0, direcionados: 0, comCpf: 0 };
  Object.keys(porDia).forEach(function (chaveDia) {
    if (chaveDia.slice(0, 7) === chaveMes) {
      const d = porDia[chaveDia];
      agg.clientes += d.clientes;
      agg.comCodigo += d.comCodigo;
      agg.direcionados += d.direcionados;
      agg.comCpf += d.comCpf;
    }
  });
  return agg;
}

function instalarGatilhoFunil() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "atualizarFunilDiario") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("atualizarFunilDiario").timeBased().everyMinutes(30).create();
  atualizarFunilDiario();
  return "Gatilho do Funil instalado (a cada 30 min) e primeira atualização feita.";
}

// ---------------------------------------------------------------------------
// REMATCH AUTOMÁTICO — quando um lead dá Codigo_Sem_Match (código não achado
// no estoque) ou Erro_RPA (anúncio caiu do ar, provavelmente vendido), procura
// outro veículo na aba Estoque_base_Dados com a MESMA Marca + Modelo, Ano até
// 1 ano acima/abaixo do desejado, e MESMO DDD de revenda que o DDD do cliente
// (regra inegociável — nunca manda pra revenda de outra região). Entre os
// candidatos que passam nessas regras, prioriza a revenda usada com MENOS
// frequência nos rematches já feitos, pra distribuir entre lojas sem forçar
// nada fora das regras acima.
//
// Quando acha candidato: atualiza a própria linha da aba Entrada com o novo
// anúncio (Código/Marca/Modelo/Ano/Link/Loja/etc.) e volta o Status pra
// "Pendente_RPA", pra o robô de RPA processar esse lead de novo — agora contra
// o anúncio novo. Registra o "antes/depois" na aba "Rematch". Quando o robô
// avisar que enviou (ou que deu erro de novo), marcarStatus() já sabe (via
// rematchEmAberto) que esse retorno é sobre o anúncio novo, e grava
// "Enviado_Rematch" em vez de "Enviado" — sem confundir com um envio normal.
//
// Cada lead só passa por UMA tentativa de rematch (controlado pela presença
// do Protocolo na aba Rematch) — se o anúncio novo também falhar, o lead fica
// parado ali (não fica tentando indefinidamente).
//
// Rodar `instalarGatilhoRematch()` uma vez pra deixar rodando sozinho.
// ---------------------------------------------------------------------------

const COL_REMATCH = {
  DATA: 1, NOME: 2, TELEFONE: 3, EMAIL: 4, CPF: 5, DDD_CLIENTE: 6,
  MOTIVO: 7, MATCH_ORIGINAL: 8, MATCH_NOVO: 9, REVENDA_NOVA: 10,
  CIDADE_NOVA: 11, LINK_NOVO: 12, PROTOCOLO: 13, STATUS_REMATCH: 14,
  CODIGO_NOVO: 15,
};

function normalizarTexto(s) {
  return String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
}

// =============================================================================
// TIPO_VEICULO (MOTO.COM.BR x USADOSBR) — 15/09, a pedido do Daniel
// =============================================================================
// Daniel opera dois sites: MOTO.COM.BR (motos) e USADOSBR (carros e demais
// veículos). Ele quer um filtro no dashboard pra separar os leads de cada
// plataforma e enxergar oportunidade de estoque por site. Como o Rematch pode
// trocar Marca/Modelo/Link_Anuncio de um lead ao longo do tempo, essa
// classificação precisa ficar "carimbada" numa coluna própria (Z / Tipo_Veiculo)
// em vez de ser calculada toda vez na hora de exibir — senão o valor podia
// sumir e voltar dependendo do estado momentâneo da linha (ex.: exatamente
// entre um rematch falho e um novo bem-sucedido).
//
// Critério de classificação (nessa ordem):
//   1) Link_Anuncio: contém "motos" -> MOTO.COM.BR, contém "carros" -> USADOSBR.
//      É o critério mais confiável — confirmado batendo as ~146 mil linhas
//      reais de Estoque_base_Dados (15/09): toda linha tem link e "motos"/
//      "carros" aparecem sempre no path da URL, sem nenhuma ambiguidade.
//   2) Sem link ainda (ex.: lead Codigo_Sem_Match, que nunca teve match) cai
//      pra Marca, mas só quando a marca é EXCLUSIVAMENTE de moto na base real
//      (MARCAS_MOTO_CONHECIDAS, levantada a partir do próprio
//      Estoque_base_Dados). Marcas que a Usadosbr vende tanto em carro quanto
//      em moto (Honda, BMW, Suzuki, Shineray, na base real) ficam de fora de
//      propósito — nesses casos, sem link, é melhor não arriscar palpite.
//   3) Marca preenchida mas não é moto conhecida -> assume USADOSBR (é o
//      grosso do negócio e da base de estoque).
//   4) Sem marca e sem link -> "-" (nada pra classificar ainda).
const TIPO_VEICULO_MOTO = "MOTO.COM.BR";
const TIPO_VEICULO_CARRO = "USADOSBR";
const TIPO_VEICULO_INDEFINIDO = "-";

// Marcas que só aparecem como moto nas ~146 mil linhas reais de
// Estoque_base_Dados (checado em 15/09). Deliberadamente NÃO inclui Honda,
// BMW, Suzuki e Shineray, que aparecem tanto em carro quanto em moto na base
// real — pra essas, o Link_Anuncio é quem decide.
const MARCAS_MOTO_CONHECIDAS = new Set([
  "avelloz", "brp", "bajaj", "brava", "buell", "cfmoto", "dafra", "ducati",
  "gas gas", "haojue", "harley-davidson", "hisun", "husqvarna", "indian",
  "irun", "kasinski", "kawasaki", "ktm", "kymco", "lev", "mv agusta", "mvk",
  "mxf", "moto chefe", "motorino", "niu", "piaggio", "royal enfield",
  "sherco", "sudu", "sundown", "triumph", "voe", "voltz", "watts", "yamaha",
  "zontes",
]);

function classificarTipoVeiculo(marca, link) {
  const linkNorm = String(link || "").toLowerCase();
  if (linkNorm.indexOf("motos") !== -1) return TIPO_VEICULO_MOTO;
  if (linkNorm.indexOf("carros") !== -1) return TIPO_VEICULO_CARRO;

  const marcaNorm = normalizarTexto(marca);
  if (!marcaNorm) return TIPO_VEICULO_INDEFINIDO;
  if (MARCAS_MOTO_CONHECIDAS.has(marcaNorm)) return TIPO_VEICULO_MOTO;
  return TIPO_VEICULO_CARRO;
}

// "Carimba" a coluna Tipo_Veiculo pra não deixar a informação sumir e voltar:
// sempre que dá pra classificar com confiança (MOTO.COM.BR ou USADOSBR),
// atualiza — mesmo que já tivesse um valor antes, porque o Rematch pode trazer
// marca/link diferentes do que tinha originalmente. Só grava "-" quando a
// célula ainda está vazia (primeira vez que essa linha é carimbada); nunca
// apaga um carimbo real já feito só porque num momento intermediário faltou
// link ou marca (ex.: o trecho que preenche Marca/Modelo/Ano de um
// Codigo_Sem_Match antes de saber se vai achar candidato).
function carimbarTipoVeiculo(entrada, numeroLinha, marca, link, valorAtual) {
  const novoTipo = classificarTipoVeiculo(marca, link);
  if (novoTipo !== TIPO_VEICULO_INDEFINIDO) {
    entrada.getRange(numeroLinha, COL.TIPO_VEICULO).setValue(novoTipo);
    return novoTipo;
  }
  if (!String(valorAtual || "").trim()) {
    entrada.getRange(numeroLinha, COL.TIPO_VEICULO).setValue(TIPO_VEICULO_INDEFINIDO);
    return TIPO_VEICULO_INDEFINIDO;
  }
  return valorAtual;
}

// DDD a partir do telefone (aceita com ou sem "55" na frente, com ou sem o
// 9º dígito) — pega sempre os 2 dígitos logo depois do código do país, se
// houver, senão os 2 primeiros dígitos do número.
function extrairDDD(telefone) {
  let d = String(telefone || "").replace(/\D/g, "");
  if (d.length >= 12 && d.slice(0, 2) === "55") d = d.slice(2);
  return d.slice(0, 2);
}

// Extrai Marca/Modelo/Ano do trecho "...gostaria de ver ofertas do veículo:
// MARCA - MODELO ano: AAAA código: NNNN" da mensagem original — usado só
// quando o Status é Codigo_Sem_Match (nesse caso a coluna Marca/Modelo/Ano da
// aba Entrada fica em branco, porque o PROCV não achou nada no estoque).
function extrairVeiculoDesejado(mensagem) {
  const m = String(mensagem || "").match(/ve[íi]culo:\s*([^-]+)-\s*(.+?)\s*ano:\s*(\d{4})/i);
  if (!m) return null;
  return { marca: m[1].trim(), modelo: m[2].trim(), ano: Number(m[3]) };
}

function getAbaRematch() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let aba = null;
  ss.getSheets().forEach(function (s) {
    if (s.getName().trim().toLowerCase() === "rematch") aba = s;
  });
  if (!aba) aba = ss.insertSheet(ABA_REMATCH);
  if (aba.getLastRow() === 0) {
    aba.getRange(1, 1, 1, CABECALHO_REMATCH.length).setValues([CABECALHO_REMATCH]);
    aba.setFrozenRows(1);
    aba.getRange(1, 1, 1, CABECALHO_REMATCH.length).setBackground("#1F3864").setFontColor("#ffffff").setFontWeight("bold");
  } else if (aba.getLastColumn() < CABECALHO_REMATCH.length) {
    // A aba já existia com dado (ex.: de antes da coluna Codigo_Novo, 15/09) —
    // o `if` acima nunca roda de novo pra ela, então o cabeçalho ficava
    // faltando as colunas novas pra sempre, mesmo com o Code.gs atualizado
    // (a própria função appendRow já escrevia o valor na coluna 15, só a
    // ETIQUETA do cabeçalho é que nunca aparecia). Completa só as colunas que
    // estão faltando à direita, sem tocar nas que já existem, mesmo padrão
    // seguro de `atualizarCabecalhoEstoque`/`atualizarCabecalhoEntrada`.
    const faltantes = CABECALHO_REMATCH.slice(aba.getLastColumn());
    aba.getRange(1, aba.getLastColumn() + 1, 1, faltantes.length).setValues([faltantes]);
    aba.getRange(1, aba.getLastColumn() - faltantes.length + 1, 1, faltantes.length)
      .setBackground("#1F3864").setFontColor("#ffffff").setFontWeight("bold");
  }
  return aba;
}

// Protocolos que já passaram por uma tentativa de rematch (com sucesso ou
// não) — usado pra nunca tentar rematch duas vezes no mesmo lead.
function protocolosComRematch() {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  const set = {};
  if (lastRow < 2) return set;
  aba.getRange(2, COL_REMATCH.PROTOCOLO, lastRow - 1, 1).getValues().forEach(function (l) {
    const p = String(l[0] || "").trim();
    if (p) set[p] = true;
  });
  return set;
}

// Quantas vezes cada revenda já recebeu um rematch — usado só pra desempatar
// entre candidatos válidos, priorizando a revenda menos usada até agora.
function contarRematchPorRevenda() {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  const contagem = {};
  if (lastRow < 2) return contagem;
  aba.getRange(2, COL_REMATCH.REVENDA_NOVA, lastRow - 1, 1).getValues().forEach(function (l) {
    const r = String(l[0] || "").trim();
    if (r) contagem[r] = (contagem[r] || 0) + 1;
  });
  return contagem;
}

// Lê a aba Rematch inteira e monta um mapa protocolo -> Set de códigos de
// anúncio (Codigo_Novo) que aquele protocolo específico já recebeu em
// tentativas anteriores. Usado pra nunca mais oferecer, pro MESMO lead, um
// anúncio que ele já tentou e já falhou antes — a pedido do Daniel em 15/09
// ("usar a aba Rematch como estoque de tentativas que não funcionaram pra
// aquele cliente"). Antes disso, `codigoExcluir` só excluía o ÚLTIMO anúncio
// (o que tinha acabado de falhar); com esse histórico, a exclusão passa a
// cobrir TODOS os anúncios que aquele protocolo já passou, não importa há
// quantas rodadas de rematch atrás.
function carregarCodigosJaTentadosPorProtocolo() {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  const mapa = {};
  if (lastRow < 2) return mapa;
  aba.getRange(2, 1, lastRow - 1, COL_REMATCH.CODIGO_NOVO).getValues().forEach(function (linha) {
    const protocolo = String(linha[COL_REMATCH.PROTOCOLO - 1] || "").trim();
    const codigo = String(linha[COL_REMATCH.CODIGO_NOVO - 1] || "").trim();
    if (!protocolo || !codigo) return; // linhas antigas (de antes dessa coluna existir) não têm Codigo_Novo — ignora, sem quebrar
    if (!mapa[protocolo]) mapa[protocolo] = new Set();
    mapa[protocolo].add(codigo);
  });
  return mapa;
}

function rematchEmAberto(protocolo) {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  if (lastRow < 2) return false;
  const dados = aba.getRange(2, COL_REMATCH.PROTOCOLO, lastRow - 1, COL_REMATCH.STATUS_REMATCH - COL_REMATCH.PROTOCOLO + 1).getValues();
  for (let i = 0; i < dados.length; i++) {
    if (String(dados[i][0]).trim() === String(protocolo).trim() && dados[i][1] === "Pendente") return true;
  }
  return false;
}

function atualizarStatusRematch(protocolo, novoStatus) {
  const aba = getAbaRematch();
  const lastRow = aba.getLastRow();
  if (lastRow < 2) return;
  const protocolos = aba.getRange(2, COL_REMATCH.PROTOCOLO, lastRow - 1, 1).getValues();
  for (let i = 0; i < protocolos.length; i++) {
    if (String(protocolos[i][0]).trim() === String(protocolo).trim()) {
      aba.getRange(i + 2, COL_REMATCH.STATUS_REMATCH).setValue(novoStatus);
      return;
    }
  }
}

function carregarEstoqueArray() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const estoque = ss.getSheetByName(ABA_ESTOQUE);
  if (!estoque) return [];
  const lastRow = estoque.getLastRow();
  if (lastRow < 2) return [];
  const dados = estoque.getRange(2, 1, lastRow - 1, CABECALHO_ESTOQUE.length).getValues();
  return dados
    .map(function (l) {
      return {
        codigo: String(l[0]).trim(), marca: l[1], modelo: l[2], ano: l[3], link: normalizarLinkAnuncio(l[4]),
        tipoBase: l[5], versao: l[6], type: l[7], idAdmix: l[8],
        nomeRevenda: l[9], revDDD: String(l[10] || "").replace(/\D/g, ""),
        valorAnuncio: l[11], cidade: l[12],
      };
    })
    .filter(function (l) { return l.codigo; });
}

// Tolerância de ano pro rematch: aceita candidato até TOLERANCIA_ANO anos pra
// mais ou pra menos do ano desejado (ajustado de ±1 pra ±2 a pedido do
// Daniel em 15/09).
const TOLERANCIA_ANO = 2;

// Acha o melhor candidato pro rematch: mesma Marca + Modelo (exato), Ano
// dentro de ±TOLERANCIA_ANO do desejado, e MESMO DDD de revenda do cliente
// (regra inegociável). Entre os candidatos válidos, prioriza lojas Credicarro
// (parceiro do banco) — só desempate, nunca fura as regras hard acima — e,
// dentro de cada grupo (Credicarro / não-Credicarro), escolhe o de revenda
// menos usada até agora nos rematches (contagemRevenda), pra manter a
// distribuição.
function buscarCandidatoRematch(desejado, ddd, codigoExcluir, contagemRevenda, idsCredicarro, estoqueCache, toleranciaAno) {
  // estoqueCache é opcional: quem processa vários leads de uma vez (rematch
  // automático, rematch em massa) deve carregar o estoque UMA VEZ com
  // carregarEstoqueArray() e passar aqui, em vez de deixar cada lead recarregar
  // a aba Estoque_base_Dados inteira do zero. Isso importa de verdade agora que
  // essa aba tem o estoque real (~146 mil linhas) — recarregar a cada lead é
  // lento o bastante pra estourar o tempo máximo de execução do Apps Script
  // (6 min) quando há vários leads pra reprocessar (era a causa do "Failed to
  // fetch" no Rematch em Massa). Só quando ninguém passa o cache (uso avulso)
  // é que carrega aqui.
  const estoque = estoqueCache || carregarEstoqueArray();
  // toleranciaAno também é opcional: por padrão usa o TOLERANCIA_ANO global
  // (±2). O Rematch em Massa (15/09, a pedido do Daniel) deixa o Daniel
  // escolher ±1/±2/±3 só pra aquela execução, sem mudar o padrão usado pelo
  // automático nem pelo Reprocessar individual.
  const tolerancia = toleranciaAno || TOLERANCIA_ANO;
  // codigoExcluir aceita tanto uma string única (um só código, uso antigo)
  // quanto um Set/array de vários códigos (15/09: histórico completo de
  // todos os anúncios que aquele protocolo já tentou, vindo da aba Rematch —
  // ver carregarCodigosJaTentadosPorProtocolo()). Normaliza pra Set aqui uma
  // vez só, pra nunca mais oferecer NENHUM deles de novo pro mesmo lead.
  const codigosExcluir = codigoExcluir instanceof Set
    ? codigoExcluir
    : new Set(Array.isArray(codigoExcluir) ? codigoExcluir : (codigoExcluir ? [codigoExcluir] : []));
  const marcaAlvo = normalizarTexto(desejado.marca);
  const modeloAlvo = normalizarTexto(desejado.modelo);
  const anoAlvo = Number(desejado.ano);

  const candidatos = estoque.filter(function (item) {
    if (codigosExcluir.has(item.codigo)) return false;
    if (normalizarTexto(item.marca) !== marcaAlvo) return false;
    if (normalizarTexto(item.modelo) !== modeloAlvo) return false;
    const anoItem = Number(item.ano);
    if (!anoItem || Math.abs(anoItem - anoAlvo) > tolerancia) return false;
    if (String(item.revDDD) !== String(ddd)) return false;
    return true;
  });

  if (candidatos.length === 0) return null;

  const ehCredicarro = function (item) {
    return !!(idsCredicarro && idsCredicarro.has(normalizarIdLoja(item.idAdmix)));
  };

  candidatos.sort(function (a, b) {
    // Lojas prioritárias (08/12/2026): 1 Acima de todos -> Credicarro ->
    // 2 Pós Credicarro -> demais. Sem lojas prioritárias ativas fica igual a
    // antes (Credicarro primeiro). Ver chavePrioridadeLoja_ em PrioridadeLojas.gs.
    const prioA = chavePrioridadeLoja_(a.idAdmix, ehCredicarro(a));
    const prioB = chavePrioridadeLoja_(b.idAdmix, ehCredicarro(b));
    if (prioA !== prioB) return prioA - prioB;
    const usoA = contagemRevenda[a.nomeRevenda] || 0;
    const usoB = contagemRevenda[b.nomeRevenda] || 0;
    return usoA - usoB;
  });

  return candidatos[0];
}

function processarRematch() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return "Aba Entrada vazia.";

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  const jaTentados = protocolosComRematch();
  const contagemRevenda = contarRematchPorRevenda();
  const idsCredicarro = carregarIdsCredicarro();
  const abaRematch = getAbaRematch();
  // Carrega o estoque UMA VEZ pra esse ciclo inteiro (ver comentário em
  // buscarCandidatoRematch) — evita reler a aba Estoque_base_Dados (hoje com o
  // estoque real, ~146 mil linhas) uma vez pra cada lead elegível.
  const estoque = carregarEstoqueArray();
  // Histórico de códigos já tentados por protocolo (15/09, a pedido do
  // Daniel) — carregado uma vez pra esse ciclo inteiro, igual ao estoque.
  const codigosJaTentadosPorProtocolo = carregarCodigosJaTentadosPorProtocolo();

  let feitos = 0;
  let semCandidato = 0;

  dados.forEach(function (linha, idx) {
    const status = linha[COL.STATUS - 1];
    if (status !== STATUS_SEM_MATCH && status !== STATUS_ERRO) return;

    const protocolo = String(linha[COL.PROTOCOLO - 1] || "").trim();
    if (!protocolo || jaTentados[protocolo]) return;

    const numeroLinha = idx + 2;
    let desejado;
    let codigoExcluir = "";
    if (status === STATUS_ERRO) {
      // O match original já existia (o anúncio é que caiu do ar) — usa o que
      // já está gravado nas colunas J/K/L (Marca/Modelo/Ano).
      desejado = {
        marca: linha[COL.MARCA - 1],
        modelo: linha[COL.MODELO - 1],
        ano: linha[COL.ANO - 1],
      };
      codigoExcluir = String(linha[COL.CODIGO_ANUNCIO - 1] || "").trim();
    } else {
      // Codigo_Sem_Match: nunca existiu um match, então extrai o veículo
      // desejado direto do texto da mensagem original.
      desejado = extrairVeiculoDesejado(linha[COL.MENSAGEM - 1]);
      // Mesmo que depois não ache candidato de estoque (ou nem dê pra
      // identificar o DDD), já deixa Marca/Modelo/Ano preenchidos na planilha
      // com o veículo que o cliente pediu — evita colunas em branco pra leads
      // Codigo_Sem_Match, inclusive os antigos (que nunca passaram por isso,
      // já que só linhas sem Status são reprocessadas por processarPendentes).
      // Só escreve se ainda estiver vazio, pra nunca sobrescrever nada.
      if (desejado && desejado.marca && desejado.modelo && desejado.ano &&
          !String(linha[COL.MARCA - 1] || "").trim()) {
        entrada.getRange(numeroLinha, COL.MARCA).setValue(desejado.marca);
        entrada.getRange(numeroLinha, COL.MODELO).setValue(desejado.modelo);
        entrada.getRange(numeroLinha, COL.ANO).setValue(desejado.ano);
        linha[COL.MARCA - 1] = desejado.marca;
        linha[COL.MODELO - 1] = desejado.modelo;
        linha[COL.ANO - 1] = desejado.ano;
      }
    }
    if (!desejado || !desejado.marca || !desejado.modelo || !desejado.ano) return;

    // Carimba Tipo_Veiculo com o melhor dado disponível até aqui, mesmo que
    // não ache candidato de estoque logo abaixo — ver comentário completo em
    // classificarTipoVeiculo/carimbarTipoVeiculo.
    carimbarTipoVeiculo(entrada, numeroLinha, desejado.marca, linha[COL.LINK_ANUNCIO - 1], linha[COL.TIPO_VEICULO - 1]);

    const telefone = linha[COL.TELEFONE - 1];
    const ddd = extrairDDD(telefone);
    if (!ddd) return;

    // Nunca oferece de novo, pra esse MESMO protocolo, nenhum anúncio que ele
    // já tentou antes (não só o último) — histórico vindo da aba Rematch.
    const codigosExcluir = new Set(codigosJaTentadosPorProtocolo[protocolo] || []);
    if (codigoExcluir) codigosExcluir.add(codigoExcluir);

    const candidato = buscarCandidatoRematch(desejado, ddd, codigosExcluir, contagemRevenda, idsCredicarro, estoque);
    if (!candidato) { semCandidato++; return; }

    entrada.getRange(numeroLinha, COL.CODIGO_ANUNCIO).setValue(candidato.codigo);
    entrada.getRange(numeroLinha, COL.MARCA).setValue(candidato.marca);
    entrada.getRange(numeroLinha, COL.MODELO).setValue(candidato.modelo);
    entrada.getRange(numeroLinha, COL.ANO).setValue(candidato.ano);
    entrada.getRange(numeroLinha, COL.LINK_ANUNCIO).setValue(candidato.link);
    entrada.getRange(numeroLinha, COL.TIPO_BASE).setValue(candidato.tipoBase);
    entrada.getRange(numeroLinha, COL.VERSAO).setValue(candidato.versao);
    entrada.getRange(numeroLinha, COL.TYPE).setValue(candidato.type);
    entrada.getRange(numeroLinha, COL.ID_ADMIX).setValue(candidato.idAdmix);
    entrada.getRange(numeroLinha, COL.NOME_REVENDA).setValue(candidato.nomeRevenda);
    entrada.getRange(numeroLinha, COL.REV_DDD).setValue(candidato.revDDD);
    entrada.getRange(numeroLinha, COL.VALOR_ANUNCIO).setValue(candidato.valorAnuncio);
    entrada.getRange(numeroLinha, COL.CIDADE).setValue(candidato.cidade);
    entrada.getRange(numeroLinha, COL.STATUS).setValue(STATUS_PENDENTE);
    entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).clearContent();
    // Recarimba com o candidato novo (marca/link podem ter mudado no rematch).
    carimbarTipoVeiculo(entrada, numeroLinha, candidato.marca, candidato.link, linha[COL.TIPO_VEICULO - 1]);

    const matchOriginal = desejado.marca + " " + desejado.modelo + " " + desejado.ano;
    const matchNovo = candidato.marca + " " + candidato.modelo + " " + candidato.ano;

    abaRematch.appendRow([
      new Date(),
      linha[COL.NOME - 1],
      linha[COL.TELEFONE - 1],
      linha[COL.EMAIL - 1],
      linha[COL.CPF - 1],
      ddd,
      status,
      matchOriginal,
      matchNovo,
      candidato.nomeRevenda,
      candidato.cidade,
      candidato.link,
      protocolo,
      "Pendente",
      candidato.codigo,
    ]);

    registrarEntregaPrioritaria_("Receptivo", candidato.idAdmix, candidato.nomeRevenda, protocolo, linha[COL.NOME - 1]);

    jaTentados[protocolo] = true;
    contagemRevenda[candidato.nomeRevenda] = (contagemRevenda[candidato.nomeRevenda] || 0) + 1;
    if (!codigosJaTentadosPorProtocolo[protocolo]) codigosJaTentadosPorProtocolo[protocolo] = new Set();
    codigosJaTentadosPorProtocolo[protocolo].add(candidato.codigo);
    feitos++;
  });

  return "Rematch: " + feitos + " lead(s) reenviado(s) pra novo anúncio, " +
    semCandidato + " sem candidato disponível ainda.";
}

function instalarGatilhoRematch() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "processarRematch") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("processarRematch").timeBased().everyMinutes(10).create();
  const resultado = processarRematch();
  return "Gatilho do Rematch instalado (a cada 10 min). Primeira rodada: " + resultado;
}

// ---------------------------------------------------------------------
// "Match manual" (15/09, a pedido do Daniel): quando ele mesmo preenche
// Marca/Modelo/Ano/Codigo_Anuncio/Link_Anuncio de um lead na mão (achou uma
// revenda por fora do fluxo automático) e quer que o RPA dispare esse
// anúncio do jeito normal, sem precisar que o sistema "ache" o candidato de
// novo. Ele escreve um marcador qualquer na coluna Match_Manual (ex.:
// "manual_dan" — o texto em si não importa pro código, é só uma etiqueta de
// quem/quando fez a mão) e essa função:
//   1. Confirma que os campos essenciais (Marca/Modelo/Ano/Codigo_Anuncio/
//      Link_Anuncio) já estão preenchidos — se não, pula e deixa o marcador
//      como está, pra tentar de novo no próximo ciclo assim que o Daniel
//      completar os dados.
//   2. Bota Status = Pendente_RPA (o robô de RPA processa como qualquer
//      outro lead pendente).
//   3. Registra uma linha na aba Rematch com Status_Rematch = "Pendente" —
//      é o mesmo sinal que `marcarStatus()` já usa pra saber que o retorno
//      do robô é sobre um "anúncio novo": quando o robô confirmar o envio,
//      o carimbo final sai automaticamente como Enviado_Rematch (ou
//      Erro_RPA, se falhar) — carimbo normal, sem nenhuma lógica nova além
//      da que já existe pro Rematch (ver marcarStatus/rematchEmAberto).
//   4. Marca a própria célula Match_Manual como "processada" (acrescenta
//      "(processado dd/MM HH:mm)" no final do texto que o Daniel escreveu) —
//      assim essa linha não é reprocessada de novo sozinha; se o Daniel
//      quiser forçar de novo mais tarde (por exemplo, trocou o anúncio),
//      basta escrever um marcador novo em cima.
function processarMatchesManuais() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return "Aba Entrada vazia.";

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  let processados = 0, pulados = 0;

  dados.forEach(function (linha, idx) {
    const marcador = String(linha[COL.MATCH_MANUAL - 1] || "").trim();
    if (!marcador || /processado/i.test(marcador)) return; // sem carimbo, ou já tratado antes

    const numeroLinha = idx + 2;
    const protocolo = String(linha[COL.PROTOCOLO - 1] || "").trim();
    const marca = String(linha[COL.MARCA - 1] || "").trim();
    const modelo = String(linha[COL.MODELO - 1] || "").trim();
    const ano = linha[COL.ANO - 1];
    const codigo = String(linha[COL.CODIGO_ANUNCIO - 1] || "").trim();
    const link = String(linha[COL.LINK_ANUNCIO - 1] || "").trim();

    if (!protocolo || !marca || !modelo || !ano || !codigo || !link) {
      pulados++;
      return; // deixa o marcador como está -- tenta de novo no próximo ciclo
    }

    const statusAtual = String(linha[COL.STATUS - 1] || "").trim();
    if (statusAtual !== STATUS_PENDENTE && statusAtual !== STATUS_ENVIADO && statusAtual !== STATUS_ENVIADO_REMATCH) {
      entrada.getRange(numeroLinha, COL.STATUS).setValue(STATUS_PENDENTE);
      entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).clearContent();

      const matchDescricao = marca + " " + modelo + " " + ano;
      getAbaRematch().appendRow([
        new Date(),
        linha[COL.NOME - 1], linha[COL.TELEFONE - 1], linha[COL.EMAIL - 1], linha[COL.CPF - 1],
        linha[COL.REV_DDD - 1] || extrairDDD(linha[COL.TELEFONE - 1]),
        "Match manual (" + marcador + ")",
        matchDescricao, matchDescricao,
        linha[COL.NOME_REVENDA - 1], linha[COL.CIDADE - 1], link,
        protocolo, "Pendente", codigo,
      ]);
      carimbarTipoVeiculo(entrada, numeroLinha, marca, link, linha[COL.TIPO_VEICULO - 1]);
    }

    const carimboFinal = marcador + " (processado " + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM HH:mm") + ")";
    entrada.getRange(numeroLinha, COL.MATCH_MANUAL).setValue(carimboFinal);
    processados++;
  });

  return "Matches manuais processados: " + processados + " (" + pulados + " pulado(s) por falta de Marca/Modelo/Ano/Codigo_Anuncio/Link_Anuncio).";
}

function instalarGatilhoMatchManual() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "processarMatchesManuais") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("processarMatchesManuais").timeBased().everyMinutes(10).create();
  const resultado = processarMatchesManuais();
  return "Gatilho do Match Manual instalado (a cada 10 min). Primeira rodada: " + resultado;
}

// =============================================================================
// FUNIL DE SIMULAÇÃO DE FINANCIAMENTO NO SITE (13/09)
// =============================================================================
// Fluxo novo, paralelo ao WhatsApp inbound de sempre: clientes que simulam
// crédito no site (importados via IMPORTRANGE pra dentro da aba
// "simulacoes_site") e que saem aprovados recebem um disparo de template
// WhatsApp (via evento customizado do SendPulse Automação 360) perguntando se
// querem contato com as lojas parceiras. A aba "Funil de atuação" registra
// quem já foi impactado (pra nunca disparar 2x, mesmo que o IMPORTRANGE
// continue trazendo a mesma linha depois) e o resultado da interação. A aba
// "clientes_site_interacao_wpp" é preenchida automaticamente pelo próprio
// SendPulse quando o cliente responde — o Code.gs só LÊ ela.
//
// Duas abas já existiam preenchidas manualmente antes desse código existir
// (processo que o Daniel fazia na mão) — o código respeita esse histórico:
// nunca reescreve uma linha já resolvida (Match Realizado / sem_interesse /
// aprovado_sem_match), só completa o que ainda está pendente e só adiciona
// linhas novas a partir de agora. "Já estar na Funil de atuação" É a marca de
// "já impactado", não importa se foi lançado manualmente ou pelo robô.
//
// Rodar `instalarGatilhoFuncilSite()` uma vez pra deixar tudo rodando sozinho
// a cada 10 min (mesmo padrão do Rematch/Funil).
// -----------------------------------------------------------------------------

const ABA_SIMULACOES_SITE = "simulacoes_site";
const COL_SIMULACOES_SITE = {
  STATUS: 2,             // B - "approved" | "reproved" | "error"
  NOME: 4,               // D
  EMAIL: 5,              // E
  CPF: 6,                // F
  TELEFONE: 7,           // G - formato "(11) 94830-8713" na planilha
  DATA_SIMULACAO: 9,     // I - data em que a pessoa simulou (todos os status)
  DATA_APROVACAO: 10,    // J - data em que saiu aprovado (só preenchida se approved)
  VALOR_APROVADO: 16,    // P
};

// Status possíveis na coluna B de simulacoes_site.
const STATUS_SIMULACAO_APPROVED = "approved";
const STATUS_SIMULACAO_REPROVED = "reproved";
const STATUS_SIMULACAO_ERROR = "error";

const ABA_FUNIL_ATUACAO = "Funil de atuação";
const COL_FUNIL_ATUACAO = {
  NOME: 1, EMAIL: 2, CPF: 3, TELEFONE: 4, CARIMBO: 5, INTERACAO: 6, DATA: 7,
};

const ABA_CLIENTES_INTERACAO_WPP = "clientes_site_interacao_wpp";
const COL_INTERACAO_WPP = {
  NOME: 1, TELEFONE: 2, DATA: 3, INTERACAO: 4,
};

const ABA_FUNIL_SITE = "Funil_Site";

// Estados possíveis na coluna F (Interação) da "Funil de atuação":
//  - "Impactado" / "Interação_inicial": pendente (disparado, sem resposta
//    ainda registrada em clientes_site_interacao_wpp) — únicos estados que o
//    robô pode sobrescrever.
//  - "Match Realizado": respondeu com interesse E achamos revenda compatível.
//  - "sem_interesse": respondeu sem interesse.
//  - "aprovado_sem_match": respondeu com interesse mas não achamos revenda
//    dentro da faixa de valor (até R$10.000 de diferença, pra cima ou pra
//    baixo do aprovado — ver TOLERANCIA_VALOR_SITE) no DDD dele.
const INTERACAO_SITE_PENDENTES = ["Impactado", "Interação_inicial"];
const INTERACAO_SITE_MATCH = "Match Realizado";
const INTERACAO_SITE_SEM_INTERESSE = "sem_interesse";
const INTERACAO_SITE_SEM_MATCH = "aprovado_sem_match";
const RESPOSTA_WPP_COM_INTERESSE = "com_interesse"; // valor exato que o SendPulse grava

// URL do evento customizado "Gringo_site_credito_aprovado" no SendPulse
// Automação 360 (REST API) — dispara o template perguntando se o cliente
// quer contato com as lojas parceiras.
const SENDPULSE_EVENTO_SITE_URL = "https://events.sendpulse.com/events/id/a1adce59d3834db488cbd766f6e61dc0/8288254";

// Telefone da planilha vem como "(11) 94830-8713" (sem DDI) — normaliza pra
// DDI+DDD+NUM (5511948308713), formato que o SendPulse exige no evento.
function normalizarTelefoneSite(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d; // ainda sem DDI -> adiciona
  return d;
}

// CPF só dígitos, sempre com 11 posições (preenche zero à esquerda se faltar
// — mesmo cuidado já tomado com o CPF da Entrada).
function normalizarCpfDigitsSite(v) {
  let d = String(v || "").replace(/\D/g, "");
  while (d.length > 0 && d.length < 11) d = "0" + d;
  return d;
}

function formatarCpfComPontuacao(cpf11) {
  if (!cpf11 || cpf11.length !== 11) return String(cpf11 || "");
  return cpf11.slice(0, 3) + "." + cpf11.slice(3, 6) + "." + cpf11.slice(6, 9) + "-" + cpf11.slice(9, 11);
}

// Dispara o evento customizado no SendPulse (POST JSON) — as chaves do
// payload têm que bater exatamente com as variáveis configuradas no evento
// "Gringo_site_credito_aprovado" (email/phone/Name/CPF/Valor_aprovado).
function dispararEventoSendPulseSite(dados) {
  const payload = {
    email: dados.email,
    phone: dados.phone,
    Name: dados.nome,
    CPF: dados.cpf,
    Valor_aprovado: String(dados.valorAprovado || ""),
  };
  const opcoes = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  };
  try {
    const resp = UrlFetchApp.fetch(SENDPULSE_EVENTO_SITE_URL, opcoes);
    const codigo = resp.getResponseCode();
    return codigo >= 200 && codigo < 300;
  } catch (e) {
    return false;
  }
}

// Teste manual com dado fixo do Daniel — roda uma vez só, na mão, pra
// conferir no "Registro" do evento (SendPulse) se o payload chega certo
// antes de ligar o disparo automático de verdade.
function testarDisparoSendPulseSite() {
  const ok = dispararEventoSendPulseSite({
    email: "daniel.silva@usadosbr.com",
    phone: "5511948308713",
    nome: "Daniel",
    cpf: "11111111111",     // placeholder — ajuste se quiser testar com outro
    valorAprovado: 35000,   // placeholder — ajuste se quiser testar com outro
  });
  return ok
    ? "Teste enviado com sucesso — confira o 'Registro' do evento no SendPulse."
    : "Falha ao enviar o teste — confira Ver > Registros de execução no Apps Script.";
}

// CPFs (dígitos) já presentes na "Funil de atuação" — presença ali = já
// impactado, seja lançado manualmente no passado ou pelo robô agora. É a
// trava que evita disparo duplicado mesmo com o IMPORTRANGE re-trazendo a
// mesma linha em "simulacoes_site" toda hora.
function carregarCpfsJaAtuados(abaFunil) {
  const set = new Set();
  const lastRow = abaFunil.getLastRow();
  if (lastRow < 2) return set;
  abaFunil.getRange(2, COL_FUNIL_ATUACAO.CPF, lastRow - 1, 1).getValues().forEach(function (l) {
    const cpf = normalizarCpfDigitsSite(l[0]);
    if (cpf) set.add(cpf);
  });
  return set;
}

// Varre "simulacoes_site", dispara o evento SendPulse pra quem está
// "approved" e ainda não está na "Funil de atuação", e registra a nova linha
// lá (Carimbo = "Atuado", Interação = "Impactado" até a resposta chegar).
function processarSimulacoesSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaSim = ss.getSheetByName(ABA_SIMULACOES_SITE);
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);
  if (!abaSim) return "Aba 'simulacoes_site' não encontrada.";
  if (!abaFunil) return "Aba 'Funil de atuação' não encontrada.";

  const lastRow = abaSim.getLastRow();
  if (lastRow < 2) return "simulacoes_site vazia.";

  const dados = abaSim.getRange(2, 1, lastRow - 1, COL_SIMULACOES_SITE.VALOR_APROVADO).getValues();
  const jaAtuados = carregarCpfsJaAtuados(abaFunil);

  let disparados = 0, pulados = 0, semContato = 0, erros = 0;
  const novasLinhas = [];

  dados.forEach(function (linha) {
    const status = String(linha[COL_SIMULACOES_SITE.STATUS - 1] || "").trim().toLowerCase();
    if (status !== "approved") return;

    const cpfDigits = normalizarCpfDigitsSite(linha[COL_SIMULACOES_SITE.CPF - 1]);
    if (!cpfDigits) return;
    if (jaAtuados.has(cpfDigits)) { pulados++; return; }

    const nome = String(linha[COL_SIMULACOES_SITE.NOME - 1] || "").trim();
    const email = String(linha[COL_SIMULACOES_SITE.EMAIL - 1] || "").trim();
    const telefone = normalizarTelefoneSite(linha[COL_SIMULACOES_SITE.TELEFONE - 1]);
    const valorAprovado = linha[COL_SIMULACOES_SITE.VALOR_APROVADO - 1];

    if (!email || !telefone) { semContato++; return; } // SendPulse exige os dois pra identificar o assinante

    const ok = dispararEventoSendPulseSite({ email: email, phone: telefone, nome: nome, cpf: cpfDigits, valorAprovado: valorAprovado });
    if (!ok) { erros++; return; }

    novasLinhas.push([nome, email, formatarCpfComPontuacao(cpfDigits), telefone, "Atuado", "Impactado", new Date()]);
    jaAtuados.add(cpfDigits); // trava também dentro da mesma rodada (evita duplicar se a linha se repetir em simulacoes_site)
    disparados++;
  });

  if (novasLinhas.length) {
    abaFunil.getRange(abaFunil.getLastRow() + 1, 1, novasLinhas.length, 7).setValues(novasLinhas);
  }

  return "Simulações site: " + disparados + " disparado(s), " + pulados + " já atuado(s) (pulado, sem duplicar), " +
    semContato + " sem e-mail/telefone (pulado), " + erros + " erro(s) no disparo pro SendPulse.";
}

// Converte um valor monetário vindo de célula da planilha pra número
// confiável, aceitando tanto uma célula já numérica (o caso comum) quanto
// texto no formato "R$ 50.000,00" (símbolo + separador de milhar "." +
// decimal ",") -- bug real pego em 15/09: a coluna Valor_Aprovado de
// "simulacoes_site" (alimentada por IMPORTRANGE de uma planilha fora do
// nosso controle) vem com as DUAS coisas misturadas na mesma coluna --
// algumas linhas como número puro (ex. 87000), outras como texto formatado
// (ex. "R$ 50.000,00") -- e todo `Number(valorTexto)` simples dá NaN pro
// segundo caso, fazendo o valor "sumir" (`Number(...) || 0` vira 0) mesmo
// quando o valor aprovado é real. Isso fazia o Rematch do Ativo declarar
// "aprovado_sem_match" pra qualquer CPF cujo valor tivesse vindo nesse
// formato de texto, mesmo com candidatos de sobra no estoque (reportado pelo
// Daniel com um caso real: CPF com R$50.000 aprovados, DDD 11, e milhares de
// anúncios compatíveis no estoque -- 67% dos aprovados auditados em
// "simulacoes_site" estavam nesse formato de texto).
function parseValorMonetario(v) {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return v;
  let s = String(v).trim();
  if (!s) return 0;
  s = s.replace(/R\$\s*/gi, "");
  s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return isNaN(n) ? 0 : n;
}

// Valor aprovado por CPF, lido direto de "simulacoes_site" — a "Funil de
// atuação" não guarda esse valor, então pro match (DDD + valor) é preciso
// voltar na fonte.
function carregarValorAprovadoPorCpf() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const aba = ss.getSheetByName(ABA_SIMULACOES_SITE);
  const map = {};
  if (!aba) return map;
  const lastRow = aba.getLastRow();
  if (lastRow < 2) return map;
  aba.getRange(2, 1, lastRow - 1, COL_SIMULACOES_SITE.VALOR_APROVADO).getValues().forEach(function (l) {
    const cpf = normalizarCpfDigitsSite(l[COL_SIMULACOES_SITE.CPF - 1]);
    if (cpf) map[cpf] = parseValorMonetario(l[COL_SIMULACOES_SITE.VALOR_APROVADO - 1]);
  });
  return map;
}

// Acha uma revenda do mesmo DDD com veículo até R$10.000 de diferença do
// valor aprovado, pra cima OU pra baixo (regra atualizada em 15/09, a pedido
// do Daniel — antes era só até R$5.000 pra baixo, nunca pra cima). Entre os
// candidatos válidos, prioriza loja Credicarro (mesmo critério já usado no
// Rematch) e, dentro de cada grupo, o valor mais próximo possível do
// aprovado (menor diferença absoluta, pra qualquer um dos dois lados).
const TOLERANCIA_VALOR_SITE = 10000;
function buscarCandidatoSite(valorAprovado, ddd, idsCredicarro, codigoExcluir, estoqueCache) {
  const valor = parseValorMonetario(valorAprovado);
  if (!valor || !ddd) return null;
  const pisoValor = valor - TOLERANCIA_VALOR_SITE;
  const tetoValor = valor + TOLERANCIA_VALOR_SITE;
  // codigoExcluir: mesmo padrão do Rematch do Receptivo (15/09) -- aceita
  // string única, array ou Set. Usado pelo "Rematch Ativos" (ver seção
  // própria) pra nunca reoferecer, pro mesmo CPF, uma revenda/anúncio que ele
  // já recebeu antes (histórico vindo da aba Rematch_Site).
  const codigosExcluir = codigoExcluir instanceof Set
    ? codigoExcluir
    : new Set(Array.isArray(codigoExcluir) ? codigoExcluir : (codigoExcluir ? [codigoExcluir] : []));
  // estoqueCache opcional: mesmo motivo do Rematch do Receptivo -- quem
  // processa vários CPFs de uma vez (Rematch Ativos em Massa, e o próprio
  // processarInteracoesSite() automático) deve carregar o estoque uma única
  // vez e passar aqui, em vez de recarregar a aba inteira (~146 mil linhas) a
  // cada CPF.
  const estoque = estoqueCache || carregarEstoqueArray();
  const candidatos = estoque.filter(function (item) {
    if (codigosExcluir.has(item.codigo)) return false;
    if (String(item.revDDD) !== String(ddd)) return false;
    const v = parseValorMonetario(item.valorAnuncio);
    if (!v) return false;
    if (v > tetoValor) return false;  // até R$10.000 de diferença pra cima
    if (v < pisoValor) return false;  // até R$10.000 de diferença pra baixo
    return true;
  });
  if (candidatos.length === 0) return null;

  candidatos.sort(function (a, b) {
    // Lojas prioritárias (08/12/2026): mesma ordem do Receptivo -- ver
    // chavePrioridadeLoja_ em PrioridadeLojas.gs.
    const prioA = chavePrioridadeLoja_(a.idAdmix, !!(idsCredicarro && idsCredicarro.has(normalizarIdLoja(a.idAdmix))));
    const prioB = chavePrioridadeLoja_(b.idAdmix, !!(idsCredicarro && idsCredicarro.has(normalizarIdLoja(b.idAdmix))));
    if (prioA !== prioB) return prioA - prioB;
    const diffA = Math.abs(parseValorMonetario(a.valorAnuncio) - valor);
    const diffB = Math.abs(parseValorMonetario(b.valorAnuncio) - valor);
    return diffA - diffB; // valor mais próximo do aprovado (pra cima ou pra baixo)
  });

  return candidatos[0];
}

// ---------------------------------------------------------------------
// "Rematch Ativos" (15/09, a pedido do Daniel): igual ao Rematch do
// Receptivo, mas pro funil Ativo -- força uma nova tentativa de achar
// revenda/veículo compatível pra CPFs que ficaram em "aprovado_sem_match"
// (o cliente topou ser contatado, mas na hora não tinha estoque dentro da
// faixa de valor). O estoque muda com o tempo, então vale tentar de novo.
// Botão individual (por CPF) e "em massa" (todos os aprovado_sem_match de
// uma vez), com histórico das tentativas na aba Rematch_Site -- nunca
// reoferece pro mesmo CPF um anúncio que ele já recebeu antes, mesmo
// mudacross várias rodadas (mesmo princípio do histórico do Receptivo, ver
// carregarCodigosJaTentadosPorProtocolo()).
// ---------------------------------------------------------------------

const ABA_REMATCH_SITE = "Rematch_Site";
const CABECALHO_REMATCH_SITE = [
  "Data", "Nome", "CPF", "Telefone", "Email", "Valor_Aprovado",
  "Revenda_Nova", "Cidade_Nova", "Valor_Anuncio_Novo", "Link_Novo",
  "Codigo_Novo",
];
const COL_REMATCH_SITE = {
  DATA: 1, NOME: 2, CPF: 3, TELEFONE: 4, EMAIL: 5, VALOR_APROVADO: 6,
  REVENDA_NOVA: 7, CIDADE_NOVA: 8, VALOR_ANUNCIO_NOVO: 9, LINK_NOVO: 10,
  CODIGO_NOVO: 11,
};

function getAbaRematchSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let aba = null;
  ss.getSheets().forEach(function (s) {
    if (s.getName().trim().toLowerCase() === "rematch_site") aba = s;
  });
  if (!aba) aba = ss.insertSheet(ABA_REMATCH_SITE);
  if (aba.getLastRow() === 0) {
    aba.getRange(1, 1, 1, CABECALHO_REMATCH_SITE.length).setValues([CABECALHO_REMATCH_SITE]);
    aba.setFrozenRows(1);
    aba.getRange(1, 1, 1, CABECALHO_REMATCH_SITE.length).setBackground("#1F3864").setFontColor("#ffffff").setFontWeight("bold");
  } else if (aba.getLastColumn() < CABECALHO_REMATCH_SITE.length) {
    // Mesma proteção aplicada em getAbaRematch() (ver bug pego em produção,
    // 15/09): completa só as colunas que faltam, sem tocar em dado existente.
    const faltantes = CABECALHO_REMATCH_SITE.slice(aba.getLastColumn());
    aba.getRange(1, aba.getLastColumn() + 1, 1, faltantes.length).setValues([faltantes]);
    aba.getRange(1, aba.getLastColumn() - faltantes.length + 1, 1, faltantes.length)
      .setBackground("#1F3864").setFontColor("#ffffff").setFontWeight("bold");
  }
  return aba;
}

// Histórico de anúncios já oferecidos por CPF (via Rematch_Site) -- mesmo
// padrão de carregarCodigosJaTentadosPorProtocolo(), só que a chave é o CPF
// (só dígitos) em vez do Protocolo.
function carregarCodigosJaTentadosPorCpfSite() {
  const aba = getAbaRematchSite();
  const lastRow = aba.getLastRow();
  const mapa = {};
  if (lastRow < 2) return mapa;
  aba.getRange(2, 1, lastRow - 1, COL_REMATCH_SITE.CODIGO_NOVO).getValues().forEach(function (linha) {
    const cpf = normalizarCpfDigitsSite(linha[COL_REMATCH_SITE.CPF - 1]);
    const codigo = String(linha[COL_REMATCH_SITE.CODIGO_NOVO - 1] || "").trim();
    if (!cpf || !codigo) return;
    if (!mapa[cpf]) mapa[cpf] = new Set();
    mapa[cpf].add(codigo);
  });
  return mapa;
}

// Grava uma linha em Rematch_Site e atualiza o mapa de histórico em memória
// (se um mapa foi passado) -- usada tanto pelo Rematch Ativos (individual e
// em massa) quanto pelo match automático do funil Ativo
// (processarInteracoesSite), pra nenhum dos dois fluxos ficar de fora do
// histórico "nunca reoferece o mesmo anúncio pra esse CPF" (ver observação
// de 15/09: antes só o Rematch Ativos gravava aqui).
function registrarRematchSite(linhaFunil, valorAprovado, candidato, codigosJaTentadosPorCpf, cpfDigits) {
  getAbaRematchSite().appendRow([
    new Date(),
    linhaFunil[COL_FUNIL_ATUACAO.NOME - 1],
    linhaFunil[COL_FUNIL_ATUACAO.CPF - 1],
    linhaFunil[COL_FUNIL_ATUACAO.TELEFONE - 1],
    linhaFunil[COL_FUNIL_ATUACAO.EMAIL - 1],
    valorAprovado,
    candidato.nomeRevenda,
    candidato.cidade,
    candidato.valorAnuncio,
    candidato.link,
    candidato.codigo,
  ]);

  if (codigosJaTentadosPorCpf) {
    if (!codigosJaTentadosPorCpf[cpfDigits]) codigosJaTentadosPorCpf[cpfDigits] = new Set();
    codigosJaTentadosPorCpf[cpfDigits].add(candidato.codigo);
  }
}

// Tenta um novo candidato pra UMA linha da "Funil de atuação" já em
// "aprovado_sem_match". Compartilhada pelo botão individual e pelo em massa.
function tentarRematchAtivoLinha(abaFunil, numeroLinha, linha, valorAprovadoPorCpf, idsCredicarro, codigosJaTentadosPorCpf, estoque) {
  const interacaoAtual = String(linha[COL_FUNIL_ATUACAO.INTERACAO - 1] || "").trim();
  if (interacaoAtual !== INTERACAO_SITE_SEM_MATCH) {
    return { sucesso: false, erro: "Esse CPF não está em 'aprovado_sem_match' (está em '" + (interacaoAtual || "vazio") + "'). Só dá pra forçar um novo match de quem ficou sem revenda compatível antes." };
  }

  const cpfDigits = normalizarCpfDigitsSite(linha[COL_FUNIL_ATUACAO.CPF - 1]);
  const valorAprovado = valorAprovadoPorCpf[cpfDigits];
  if (!valorAprovado) {
    return { sucesso: false, erro: "Não encontrei o valor aprovado desse CPF em 'simulacoes_site'." };
  }

  const tel = normalizarTelefoneSite(linha[COL_FUNIL_ATUACAO.TELEFONE - 1]);
  const ddd = extrairDDD(tel);
  if (!ddd) {
    return { sucesso: false, erro: "Não deu pra identificar o DDD do cliente a partir do telefone." };
  }

  const codigosExcluir = new Set((codigosJaTentadosPorCpf && codigosJaTentadosPorCpf[cpfDigits]) || []);
  const candidato = buscarCandidatoSite(valorAprovado, ddd, idsCredicarro, codigosExcluir, estoque);
  if (!candidato) {
    return { sucesso: false, erro: "Nenhuma revenda dentro da faixa de ±R$" + TOLERANCIA_VALOR_SITE.toLocaleString("pt-BR") + " do valor aprovado (mesmo DDD do cliente) que esse CPF ainda não tenha recebido antes." };
  }

  abaFunil.getRange(numeroLinha, COL_FUNIL_ATUACAO.INTERACAO).setValue(INTERACAO_SITE_MATCH);
  registrarRematchSite(linha, valorAprovado, candidato, codigosJaTentadosPorCpf, cpfDigits);
  registrarEntregaPrioritaria_("Ativo", candidato.idAdmix, candidato.nomeRevenda, formatarCpfComPontuacao(cpfDigits), linha[COL_FUNIL_ATUACAO.NOME - 1]);

  return {
    sucesso: true,
    mensagem: "Novo match: " + candidato.nomeRevenda + " — R$ " + Number(candidato.valorAnuncio).toLocaleString("pt-BR") + " (" + candidato.cidade + ")",
  };
}

// Botão "Rematch Ativo" (individual, por CPF) do dashboard.
function refreshMatchAtivoManual(cpf) {
  const cpfDigits = normalizarCpfDigitsSite(cpf);
  if (!cpfDigits) return { sucesso: false, erro: "CPF inválido." };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);
  if (!abaFunil) return { sucesso: false, erro: "Aba 'Funil de atuação' não encontrada." };

  const lastRow = abaFunil.getLastRow();
  if (lastRow < 2) return { sucesso: false, erro: "Funil de atuação vazia." };

  const dados = abaFunil.getRange(2, 1, lastRow - 1, 7).getValues();
  const idx = dados.findIndex(function (l) {
    return normalizarCpfDigitsSite(l[COL_FUNIL_ATUACAO.CPF - 1]) === cpfDigits;
  });
  if (idx === -1) return { sucesso: false, erro: "CPF não encontrado na 'Funil de atuação'." };

  const valorAprovadoPorCpf = carregarValorAprovadoPorCpf();
  const idsCredicarro = carregarIdsCredicarro();
  const codigosJaTentadosPorCpf = carregarCodigosJaTentadosPorCpfSite();
  const numeroLinha = idx + 2;
  return tentarRematchAtivoLinha(abaFunil, numeroLinha, dados[idx], valorAprovadoPorCpf, idsCredicarro, codigosJaTentadosPorCpf);
}

// Botão "Rematch Ativos em Massa" do dashboard -- reprocessa TODOS os CPFs em
// "aprovado_sem_match" de uma vez. Mesmo padrão de lote do Rematch em Massa
// do Receptivo (LIMITE_MASSA_POR_CHAMADA), pro mesmo motivo (não estourar o
// tempo máximo de execução do Apps Script com muitos CPFs pendentes).
// offsetInicial: mesmo mecanismo (e mesmo motivo) do refreshMatchEmMassa
// acima -- sem isso, CPFs que nunca têm candidato ficam bloqueando o início
// da lista pra sempre, e o loop de lotes do dashboard nunca converge.
function refreshMatchAtivoEmMassa(offsetInicial) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);
  if (!abaFunil) return { sucesso: false, erro: "Aba 'Funil de atuação' não encontrada." };

  const lastRow = abaFunil.getLastRow();
  if (lastRow < 2) {
    return { sucesso: true, processados: 0, sucessoQtd: 0, semMatchQtd: 0, restantes: 0, resultados: [] };
  }

  const dados = abaFunil.getRange(2, 1, lastRow - 1, 7).getValues();
  const valorAprovadoPorCpf = carregarValorAprovadoPorCpf();
  const idsCredicarro = carregarIdsCredicarro();
  const codigosJaTentadosPorCpf = carregarCodigosJaTentadosPorCpfSite();
  const estoque = carregarEstoqueArray();

  let sucesso = 0, semMatch = 0, processadosNesseLote = 0;
  const resultados = [];
  const inicio = Math.max(0, parseInt(offsetInicial, 10) || 0);

  for (let i = inicio; i < dados.length; i++) {
    const linha = dados[i];
    const interacaoAtual = String(linha[COL_FUNIL_ATUACAO.INTERACAO - 1] || "").trim();
    if (interacaoAtual !== INTERACAO_SITE_SEM_MATCH) continue;

    if (processadosNesseLote >= LIMITE_MASSA_POR_CHAMADA) {
      let restantes = 0;
      for (let j = i; j < dados.length; j++) {
        if (String(dados[j][COL_FUNIL_ATUACAO.INTERACAO - 1] || "").trim() === INTERACAO_SITE_SEM_MATCH) restantes++;
      }
      return {
        sucesso: true,
        processados: sucesso + semMatch,
        sucessoQtd: sucesso,
        semMatchQtd: semMatch,
        restantes: restantes,
        proximoOffset: i,
        resultados: resultados.slice(0, 50),
      };
    }

    const numeroLinha = i + 2;
    const cpfFormatado = String(linha[COL_FUNIL_ATUACAO.CPF - 1] || "").trim();
    const resultado = tentarRematchAtivoLinha(abaFunil, numeroLinha, linha, valorAprovadoPorCpf, idsCredicarro, codigosJaTentadosPorCpf, estoque);
    processadosNesseLote++;

    if (resultado.sucesso) {
      sucesso++;
      resultados.push({ cpf: cpfFormatado, resultado: "✅ " + resultado.mensagem });
    } else {
      semMatch++;
      resultados.push({ cpf: cpfFormatado, resultado: "❌ " + resultado.erro });
    }
  }

  return {
    sucesso: true,
    processados: sucesso + semMatch,
    sucessoQtd: sucesso,
    semMatchQtd: semMatch,
    restantes: 0,
    proximoOffset: dados.length,
    resultados: resultados.slice(0, 50),
  };
}

// Lê "clientes_site_interacao_wpp" (preenchida sozinha pelo SendPulse) e
// resolve, na "Funil de atuação", toda linha ainda pendente ("Impactado" /
// "Interação_inicial") cujo telefone já tenha uma resposta registrada. Nunca
// mexe numa linha já resolvida (Match Realizado / sem_interesse /
// aprovado_sem_match) — respeita o histórico já lançado manualmente.
function processarInteracoesSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);
  const abaInteracao = ss.getSheetByName(ABA_CLIENTES_INTERACAO_WPP);
  if (!abaFunil) return "Aba 'Funil de atuação' não encontrada.";
  if (!abaInteracao) return "Aba 'clientes_site_interacao_wpp' não encontrada.";

  const lastRowFunil = abaFunil.getLastRow();
  if (lastRowFunil < 2) return "Funil de atuação vazia.";
  const lastRowInteracao = abaInteracao.getLastRow();
  if (lastRowInteracao < 2) return "Sem interações registradas ainda em clientes_site_interacao_wpp.";

  const interacoesPorTelefone = {};
  abaInteracao.getRange(2, 1, lastRowInteracao - 1, 4).getValues().forEach(function (l) {
    const tel = normalizarTelefoneSite(l[COL_INTERACAO_WPP.TELEFONE - 1]);
    if (tel) interacoesPorTelefone[tel] = String(l[COL_INTERACAO_WPP.INTERACAO - 1] || "").trim();
  });

  const idsCredicarro = carregarIdsCredicarro();
  const valorAprovadoPorCpf = carregarValorAprovadoPorCpf();
  const linhasFunil = abaFunil.getRange(2, 1, lastRowFunil - 1, 7).getValues();
  // Carrega o estoque UMA VEZ pra esse ciclo inteiro (mesmo motivo do Rematch
  // do Receptivo, ver buscarCandidatoRematch) -- evita reler a aba
  // Estoque_base_Dados (~146 mil linhas) uma vez por CPF pendente.
  const estoque = carregarEstoqueArray();
  // Histórico de anúncios já oferecidos por CPF (ver Rematch Ativos, 15/09) --
  // carregado aqui também pra esse primeiro match automático já entrar no
  // mesmo histórico usado pelo Rematch Ativos manual, sem lacuna.
  const codigosJaTentadosPorCpf = carregarCodigosJaTentadosPorCpfSite();

  let resolvidos = 0, matches = 0, semInteresse = 0, semMatch = 0;

  linhasFunil.forEach(function (linha, idx) {
    const interacaoAtual = String(linha[COL_FUNIL_ATUACAO.INTERACAO - 1] || "").trim();
    if (INTERACAO_SITE_PENDENTES.indexOf(interacaoAtual) === -1) return; // já resolvida, não mexe

    const tel = normalizarTelefoneSite(linha[COL_FUNIL_ATUACAO.TELEFONE - 1]);
    if (!tel || !(tel in interacoesPorTelefone)) return; // ainda sem resposta

    const respostaBruta = interacoesPorTelefone[tel].toLowerCase();
    const numeroLinha = idx + 2;

    if (respostaBruta === RESPOSTA_WPP_COM_INTERESSE) {
      const cpfDigits = normalizarCpfDigitsSite(linha[COL_FUNIL_ATUACAO.CPF - 1]);
      const valorAprovado = valorAprovadoPorCpf[cpfDigits];
      const ddd = extrairDDD(tel);
      const codigosExcluir = new Set((codigosJaTentadosPorCpf && codigosJaTentadosPorCpf[cpfDigits]) || []);
      const candidato = buscarCandidatoSite(valorAprovado, ddd, idsCredicarro, codigosExcluir, estoque);
      if (candidato) {
        abaFunil.getRange(numeroLinha, COL_FUNIL_ATUACAO.INTERACAO).setValue(INTERACAO_SITE_MATCH);
        registrarRematchSite(linha, valorAprovado, candidato, codigosJaTentadosPorCpf, cpfDigits);
        registrarEntregaPrioritaria_("Ativo", candidato.idAdmix, candidato.nomeRevenda, formatarCpfComPontuacao(cpfDigits), linha[COL_FUNIL_ATUACAO.NOME - 1]);
        matches++;
      } else {
        abaFunil.getRange(numeroLinha, COL_FUNIL_ATUACAO.INTERACAO).setValue(INTERACAO_SITE_SEM_MATCH);
        semMatch++;
      }
    } else {
      abaFunil.getRange(numeroLinha, COL_FUNIL_ATUACAO.INTERACAO).setValue(INTERACAO_SITE_SEM_INTERESSE);
      semInteresse++;
    }
    resolvidos++;
  });

  return "Interações site processadas: " + resolvidos + " (Match Realizado: " + matches +
    ", sem_interesse: " + semInteresse + ", aprovado_sem_match: " + semMatch + ").";
}

// Recalcula o "Funil_Site" seguindo à risca as fórmulas da coluna E daquela
// aba (mesmas que o Daniel já usava no processo manual):
//  - Clientes recebidos = qtd de CPFs (coluna F) em simulacoes_site
//  - Pré-aprovados = qtd de CPFs em simulacoes_site com coluna B = "approved"
//  - Abordados = qtd de clientes aprovados ("Approved") — mesma base de
//    Pré-aprovados, exatamente como descrito na aba
//  - Com interação = com_interesse + Match Realizado + sem_interesse
//    (aba clientes_site_interacao_wpp — regra nova de 14/10)
//  - Direcionados para loja = com_interesse + Match Realizado (idem)
// Nunca deixa os números caírem abaixo do que já está na planilha (pedido
// explícito do Daniel: "esse funil deve ser contado desses números pra cima,
// não menos que isso") — sempre grava o maior valor entre o calculado agora
// e o que já estava na célula.
function atualizarFunilSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaSim = ss.getSheetByName(ABA_SIMULACOES_SITE);
  const abaFunilAtuacao = ss.getSheetByName(ABA_FUNIL_ATUACAO);
  const abaFunilSite = ss.getSheetByName(ABA_FUNIL_SITE);
  if (!abaSim || !abaFunilAtuacao || !abaFunilSite) {
    return "Faltou alguma aba (simulacoes_site / Funil de atuação / Funil_Site).";
  }

  let clientesRecebidos = 0, preAprovados = 0;
  const lastRowSim = abaSim.getLastRow();
  if (lastRowSim >= 2) {
    abaSim.getRange(2, 1, lastRowSim - 1, COL_SIMULACOES_SITE.VALOR_APROVADO).getValues().forEach(function (l) {
      const cpf = normalizarCpfDigitsSite(l[COL_SIMULACOES_SITE.CPF - 1]);
      if (!cpf) return;
      clientesRecebidos++;
      const status = String(l[COL_SIMULACOES_SITE.STATUS - 1] || "").trim().toLowerCase();
      if (status === "approved") preAprovados++;
    });
  }
  const abordados = preAprovados; // mesma definição usada na aba (ver comentário acima)

  // Regra nova (14/10): conta na aba clientes_site_interacao_wpp
  //   Com interação = com_interesse + Match Realizado + sem_interesse
  //   Direcionados  = com_interesse + Match Realizado
  const it = contarInteracoesWppSite();
  const comInteracao = it.comInteracao;
  const direcionadosLoja = it.matchRealizado;

  const linhas = {
    "Clientes recebidos": clientesRecebidos,
    "Pré-aprovados": preAprovados,
    "Abordados": abordados,
    "Com interação": comInteracao,
    "Direcionados para loja": direcionadosLoja,
  };

  const lastRowFunilSite = abaFunilSite.getLastRow();
  if (lastRowFunilSite < 2) return "Aba Funil_Site sem linhas de rótulo (A) pra preencher.";
  const rotulos = abaFunilSite.getRange(2, 1, lastRowFunilSite - 1, 1).getValues();
  const valoresAtuais = abaFunilSite.getRange(2, 2, lastRowFunilSite - 1, 1).getValues();

  let baseParaPercentual = clientesRecebidos; // "Clientes recebidos" é a base (linha 1, sem %)
  rotulos.forEach(function (l, idx) {
    const rotulo = String(l[0] || "").trim();
    if (!(rotulo in linhas)) return;
    const numeroLinha = idx + 2;
    const calculado = linhas[rotulo];
    const atual = Number(valoresAtuais[idx][0]) || 0;
    const valorFinal = Math.max(calculado, atual); // nunca regride
    abaFunilSite.getRange(numeroLinha, 2).setValue(valorFinal);

    // % em relação à etapa anterior imediatamente acima com valor > 0 (mesmo
    // padrão da tabela original: Pré-aprovados% é sobre Clientes recebidos,
    // Abordados% sobre Pré-aprovados, Com interação% sobre Abordados,
    // Direcionados% sobre Com interação).
    if (rotulo !== "Clientes recebidos" && baseParaPercentual > 0) {
      abaFunilSite.getRange(numeroLinha, 3).setValue(Math.round((valorFinal / baseParaPercentual) * 100) / 100);
    }
    baseParaPercentual = valorFinal;
  });

  return "Funil_Site atualizado: recebidos=" + clientesRecebidos + ", pré-aprovados=" + preAprovados +
    ", abordados=" + abordados + ", com interação=" + comInteracao + ", direcionados=" + direcionadosLoja + ".";
}

// Normaliza a data pra "yyyy-MM-dd" (ordenável como texto), aceitando tanto
// um Date de verdade quanto texto "dd/mm/aaaa" — várias abas da planilha têm
// as duas formas misturadas hoje: linhas antigas lançadas à mão (ou
// digitadas manualmente) viram texto "07/07/2026", linhas novas gravadas
// pelo robô (new Date()) viram Date de verdade. Sem essa normalização, a
// ordenação por string mistura os dois formatos incorretamente (ou, pior,
// gera uma chave que quebra `new Date(chave + "T00:00:00")` mais adiante,
// zerando o painel inteiro — foi exatamente isso que aconteceu no "Resumo do
// funil" do dashboard, ver getStats() abaixo). Usada tanto pela aba Entrada
// quanto por simulacoes_site/Funil de atuação.
function formatarDiaChave(data) {
  if (data instanceof Date) {
    return Utilities.formatDate(data, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  // Célula numérica "crua" (perdeu a formatação de data em algum momento --
  // visto em produção em 14/09, linhas novas caindo como número tipo 46278 em
  // vez de Date). É o número de série de data do Google Sheets/Excel: dias
  // desde 1899-12-30. Sem isso, `String(data).slice(0,10)` mais abaixo devolve
  // o número cru (ex. "46278"), que nem ordena certo nem faz sentido no
  // dashboard -- foi isso que apareceu como rótulo esquisito no gráfico
  // "Leads por dia".
  if (typeof data === "number" && isFinite(data) && data > 20000 && data < 80000) {
    const ms = Math.round((data - 25569) * 86400 * 1000);
    return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  const texto = String(data || "").trim();
  if (!texto) return "";
  const m = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // dd/mm/aaaa
  if (m) {
    const dd = m[1].padStart(2, "0");
    const mm = m[2].padStart(2, "0");
    return m[3] + "-" + mm + "-" + dd;
  }
  const m2 = texto.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); // já em yyyy-MM-dd (ou yyyy-M-d)
  if (m2) return m2[1] + "-" + m2[2].padStart(2, "0") + "-" + m2[3].padStart(2, "0");
  return texto.slice(0, 10); // formato desconhecido -- melhor esforço, não quebra
}

// -----------------------------------------------------------------------------
// Contagem de interações do funil do site — regra nova (14/10, pedido do Daniel)
// Fonte: aba clientes_site_interacao_wpp (o que o cliente respondeu no WhatsApp)
//   Com interação          = com_interesse + Match Realizado + sem_interesse
//   Direcionados para loja = com_interesse + Match Realizado
// Conta LINHA a linha da aba (sem deduplicar telefone).
// Data por dia (pro filtro de período do dashboard): usa a coluna Data da
// própria aba; se estiver vazia, usa a data de abordagem do mesmo telefone na
// "Funil de atuação". Sem nenhuma das duas, a linha conta no total mas não
// entra nos números por dia.
// Também devolve aprovadoSemMatch (informativo): quantos da "Funil de
// atuação" estão como aprovado_sem_match (disse sim, mas o robô não achou
// carro na faixa de valor/DDD).
// -----------------------------------------------------------------------------
function contarInteracoesWppSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaWpp = ss.getSheetByName(ABA_CLIENTES_INTERACAO_WPP);
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);

  const r = {
    comInteracao: 0, comInteresse: 0, semInteresse: 0, matchRealizado: 0, semMatch: 0,
    aprovadoSemMatch: 0,
    porDiaInteracao: {}, porDiaComInteresse: {}, porDiaSemInteresse: {}, porDiaMatch: {},
  };

  // Data de abordagem por telefone (Funil de atuação) + contagem de aprovado_sem_match
  const diaAbordagemPorTel = {};
  if (abaFunil && abaFunil.getLastRow() >= 2) {
    abaFunil.getRange(2, 1, abaFunil.getLastRow() - 1, 7).getValues().forEach(function (l) {
      const tel = normalizarTelefoneSite(l[COL_FUNIL_ATUACAO.TELEFONE - 1]);
      const dia = formatarDiaChave(l[COL_FUNIL_ATUACAO.DATA - 1]);
      if (tel && dia && !diaAbordagemPorTel[tel]) diaAbordagemPorTel[tel] = dia;
      if (String(l[COL_FUNIL_ATUACAO.INTERACAO - 1] || "").trim() === INTERACAO_SITE_SEM_MATCH) r.aprovadoSemMatch++;
    });
  }

  if (!abaWpp || abaWpp.getLastRow() < 2) return r;

  const somaDia = function (obj, dia) { if (dia) obj[dia] = (obj[dia] || 0) + 1; };
  const MATCH = INTERACAO_SITE_MATCH.toLowerCase().replace(/\s+/g, "_");             // "match_realizado"
  const COM = RESPOSTA_WPP_COM_INTERESSE.toLowerCase();                               // "com_interesse"
  const SEM = INTERACAO_SITE_SEM_INTERESSE.toLowerCase();                             // "sem_interesse"

  abaWpp.getRange(2, 1, abaWpp.getLastRow() - 1, 4).getValues().forEach(function (l) {
    const st = String(l[COL_INTERACAO_WPP.INTERACAO - 1] || "").trim().toLowerCase().replace(/\s+/g, "_");
    if (st !== MATCH && st !== COM && st !== SEM) return; // vazio / outro valor -> ignora

    const tel = normalizarTelefoneSite(l[COL_INTERACAO_WPP.TELEFONE - 1]);
    const dia = formatarDiaChave(l[COL_INTERACAO_WPP.DATA - 1]) || diaAbordagemPorTel[tel] || "";

    r.comInteracao++; somaDia(r.porDiaInteracao, dia);
    if (st === SEM) {
      r.semInteresse++; somaDia(r.porDiaSemInteresse, dia);
    } else { // com_interesse ou Match Realizado
      r.comInteresse++;   somaDia(r.porDiaComInteresse, dia);
      r.matchRealizado++; somaDia(r.porDiaMatch, dia);
    }
  });
  return r;
}

// Estatísticas agregadas do funil de simulação de crédito do site, pro
// dashboard público (aba "Leads Aprovados - UBR") — chamado de dentro do
// getStats() e devolvido como o campo `site`. Nunca inclui nome/e-mail/CPF/
// telefone (mesma regra de privacidade do resto do getStats()).
function getStatsSite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const abaSim = ss.getSheetByName(ABA_SIMULACOES_SITE);
  const abaFunil = ss.getSheetByName(ABA_FUNIL_ATUACAO);

  const vazio = {
    totalSimulacoes: 0,
    porStatus: { approved: 0, reproved: 0, error: 0 },
    porDiaStatus: {},
    ticketMedioAprovados: 0,
    abordados: 0,
    porDiaAbordados: {},
    comInteracao: 0,
    comInteresse: 0,
    semInteresse: 0,
    matchRealizado: 0,
    semMatch: 0,
    aprovadoSemMatch: 0,
  };
  if (!abaSim || !abaFunil) return vazio;

  const porStatus = { approved: 0, reproved: 0, error: 0 };
  const porDiaStatus = {}; // { "yyyy-MM-dd": {approved,reproved,error} }
  let totalSimulacoes = 0;
  let somaAprovados = 0, qtdAprovados = 0;
  const porDiaTicket = {}; // { "yyyy-MM-dd": {soma, qtd} } -- pro filtro de período do dashboard

  const lastRowSim = abaSim.getLastRow();
  if (lastRowSim >= 2) {
    abaSim.getRange(2, 1, lastRowSim - 1, COL_SIMULACOES_SITE.VALOR_APROVADO).getValues().forEach(function (l) {
      const cpf = normalizarCpfDigitsSite(l[COL_SIMULACOES_SITE.CPF - 1]);
      if (!cpf) return;
      totalSimulacoes++;

      const status = String(l[COL_SIMULACOES_SITE.STATUS - 1] || "").trim().toLowerCase();
      if (status === STATUS_SIMULACAO_APPROVED || status === STATUS_SIMULACAO_REPROVED || status === STATUS_SIMULACAO_ERROR) {
        porStatus[status]++;
      }

      const dia = formatarDiaChave(l[COL_SIMULACOES_SITE.DATA_SIMULACAO - 1]);
      if (dia) {
        if (!porDiaStatus[dia]) porDiaStatus[dia] = { approved: 0, reproved: 0, error: 0 };
        if (status === STATUS_SIMULACAO_APPROVED || status === STATUS_SIMULACAO_REPROVED || status === STATUS_SIMULACAO_ERROR) {
          porDiaStatus[dia][status]++;
        }
      }

      if (status === STATUS_SIMULACAO_APPROVED) {
        // parseValorMonetario -- não Number() puro -- por causa do mesmo bug
        // de formato misto ("R$ 50.000,00" texto x número puro) achado em
        // 15/09 (ver comentário completo em cima de parseValorMonetario()).
        // Sem isso, o "Ticket médio de aprovados" ficava sub-contado: as
        // linhas em formato de texto viravam 0 e nem entravam na média.
        const valor = parseValorMonetario(l[COL_SIMULACOES_SITE.VALOR_APROVADO - 1]);
        if (valor > 0) {
          somaAprovados += valor; qtdAprovados++;
          if (dia) {
            if (!porDiaTicket[dia]) porDiaTicket[dia] = { soma: 0, qtd: 0 };
            porDiaTicket[dia].soma += valor; porDiaTicket[dia].qtd++;
          }
        }
      }
    });
  }
  const ticketMedioAprovados = qtdAprovados ? Math.round((somaAprovados / qtdAprovados) * 100) / 100 : 0;

  let abordados = 0;
  const porDiaAbordados = {};

  const lastRowFunil = abaFunil.getLastRow();
  if (lastRowFunil >= 2) {
    abaFunil.getRange(2, 1, lastRowFunil - 1, 7).getValues().forEach(function (l) {
      abordados++;
      const dia = formatarDiaChave(l[COL_FUNIL_ATUACAO.DATA - 1]);
      if (dia) porDiaAbordados[dia] = (porDiaAbordados[dia] || 0) + 1;
    });
  }

  // Interação / interesse / direcionados: regra nova de 14/10, contada na aba
  // clientes_site_interacao_wpp (ver contarInteracoesWppSite()).
  const it = contarInteracoesWppSite();

  return {
    totalSimulacoes: totalSimulacoes,
    porStatus: porStatus,
    porDiaStatus: porDiaStatus,
    ticketMedioAprovados: ticketMedioAprovados,
    abordados: abordados,
    porDiaAbordados: porDiaAbordados,
    porDiaTicket: porDiaTicket,
    comInteracao: it.comInteracao,
    comInteresse: it.comInteresse,
    semInteresse: it.semInteresse,
    matchRealizado: it.matchRealizado,
    semMatch: it.semMatch,              // 0 pela regra nova (com_interesse já conta como direcionado)
    aprovadoSemMatch: it.aprovadoSemMatch,
    porDiaInteracao: it.porDiaInteracao,
    porDiaComInteresse: it.porDiaComInteresse,
    porDiaSemInteresse: it.porDiaSemInteresse,
    porDiaMatch: it.porDiaMatch,
  };
}


// ===== NOVO: Adicionar cabeçalho Tentativas_Rematch (rodar uma vez) =====
function adicionarCabecalhoTentativas() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  if (!entrada) return "Aba Entrada não encontrada";
  
  const cabecalho = entrada.getRange(1, 1, 1, entrada.getLastColumn()).getValues()[0];
  if (cabecalho.indexOf("Tentativas_Rematch") === -1) {
    entrada.getRange(1, COL.TENTATIVAS_REMATCH).setValue("Tentativas_Rematch");
    return "Coluna Tentativas_Rematch adicionada!";
  }
  return "Coluna Tentativas_Rematch já existe";
}

// ===== Refresh Match manual (individual e em massa) =====
//
// Os dois botões do dashboard ("Reprocessar" e "Rematch em Massa") caem
// aqui. Importante: os dois REAPROVEITAM exatamente a mesma lógica de
// match do Rematch automático (buscarCandidatoRematch/extrairVeiculoDesejado,
// mais acima, na seção "REMATCH AUTOMÁTICO") — mesmas regras de
// Marca+Modelo+Ano±TOLERANCIA_ANO+DDD (nunca flexibilizadas), mesma prioridade Credicarro,
// mesmo balanceamento por revenda menos usada — em vez de duplicar essa
// lógica com uma versão mais simples. Isso evita ter duas implementações
// divergentes da mesma regra de negócio (uma versão anterior definia uma
// SEGUNDA função `buscarCandidatoRematch`, com nome igual à original, o que
// em Apps Script sobrescreve silenciosamente a primeira — a automática
// passou a rodar sem checar DDD nem prioridade Credicarro. Removida).
//
// "Uma tentativa só por lead" usa o mesmo controle já existente pro Rematch
// automático: presença do protocolo na aba Rematch (protocolosComRematch()).
// Não existe um segundo contador (a coluna Tentativas_Rematch/COL.TENTATIVAS_REMATCH
// ficou de uma tentativa anterior de implementar isso separado — inofensiva,
// mas não é mais usada pra bloquear nada; pode ignorar essa coluna).

// Tentativa de rematch pra UMA linha da aba Entrada — função compartilhada
// pelo botão individual e pelo botão em massa, pra garantir que os dois se
// comportam exatamente igual (e igual ao automático).
function tentarRematchLinha(entrada, numeroLinha, linha, status, jaTentados, contagemRevenda, idsCredicarro, origem, estoque, toleranciaAno, codigosJaTentadosPorProtocolo) {
  let desejado;
  let codigoExcluir = "";
  if (status === STATUS_ERRO) {
    // O match original já existia — o anúncio é que caiu do ar. Usa o que já
    // está gravado nas colunas de Marca/Modelo/Ano.
    desejado = {
      marca: linha[COL.MARCA - 1],
      modelo: linha[COL.MODELO - 1],
      ano: linha[COL.ANO - 1],
    };
    codigoExcluir = String(linha[COL.CODIGO_ANUNCIO - 1] || "").trim();
  } else {
    // Codigo_Sem_Match: nunca existiu match — extrai o veículo desejado do
    // texto original da mensagem (mesmo padrão "veículo: MARCA - MODELO
    // ano: AAAA código: NNNN" usado pelo Rematch automático).
    desejado = extrairVeiculoDesejado(linha[COL.MENSAGEM - 1]);
    // Mesmo que depois não ache candidato de estoque (ou nem dê pra
    // identificar o DDD), já deixa Marca/Modelo/Ano preenchidos na planilha
    // com o veículo que o cliente pediu — evita colunas em branco pra leads
    // Codigo_Sem_Match, inclusive os antigos/retroativos. Só escreve se ainda
    // estiver vazio, pra nunca sobrescrever nada.
    if (desejado && desejado.marca && desejado.modelo && desejado.ano &&
        !String(linha[COL.MARCA - 1] || "").trim()) {
      entrada.getRange(numeroLinha, COL.MARCA).setValue(desejado.marca);
      entrada.getRange(numeroLinha, COL.MODELO).setValue(desejado.modelo);
      entrada.getRange(numeroLinha, COL.ANO).setValue(desejado.ano);
      linha[COL.MARCA - 1] = desejado.marca;
      linha[COL.MODELO - 1] = desejado.modelo;
      linha[COL.ANO - 1] = desejado.ano;
    }
  }
  if (!desejado || !desejado.marca || !desejado.modelo || !desejado.ano) {
    return { sucesso: false, erro: "Não consegui identificar marca/modelo/ano do veículo desejado nesse lead." };
  }

  // Carimba Tipo_Veiculo com o melhor dado que já temos até aqui (marca
  // recém-identificada + link ainda existente na linha, se houver), mesmo que
  // o candidato de rematch não seja encontrado logo abaixo — assim a
  // informação não fica perdida em quem falha o rematch.
  carimbarTipoVeiculo(entrada, numeroLinha, desejado.marca, linha[COL.LINK_ANUNCIO - 1], linha[COL.TIPO_VEICULO - 1]);

  const telefone = linha[COL.TELEFONE - 1];
  const ddd = extrairDDD(telefone);
  if (!ddd) {
    return { sucesso: false, erro: "Não deu pra identificar o DDD do cliente a partir do telefone (Marca/Modelo/Ano do veículo desejado já foram preenchidos, se estavam em branco)." };
  }

  const protocolo = String(linha[COL.PROTOCOLO - 1] || "").trim();

  // Nunca oferece de novo, pra esse MESMO protocolo, nenhum anúncio que ele
  // já tentou antes (não só o último) — histórico vindo da aba Rematch, a
  // pedido do Daniel em 15/09 ("usar a aba Rematch como estoque de
  // tentativas que não funcionaram pra aquele cliente").
  const codigosExcluir = new Set((codigosJaTentadosPorProtocolo && codigosJaTentadosPorProtocolo[protocolo]) || []);
  if (codigoExcluir) codigosExcluir.add(codigoExcluir);

  const toleranciaEfetiva = toleranciaAno || TOLERANCIA_ANO;
  const candidato = buscarCandidatoRematch(desejado, ddd, codigosExcluir, contagemRevenda, idsCredicarro, estoque, toleranciaEfetiva);
  if (!candidato) {
    return { sucesso: false, erro: "Nenhum veículo equivalente no estoque agora (mesma marca/modelo, ano ±" + toleranciaEfetiva + ", mesmo DDD do cliente, e que esse lead ainda não tenha tentado antes). Marca/Modelo/Ano do veículo desejado já foram preenchidos, se estavam em branco." };
  }

  entrada.getRange(numeroLinha, COL.CODIGO_ANUNCIO).setValue(candidato.codigo);
  entrada.getRange(numeroLinha, COL.MARCA).setValue(candidato.marca);
  entrada.getRange(numeroLinha, COL.MODELO).setValue(candidato.modelo);
  entrada.getRange(numeroLinha, COL.ANO).setValue(candidato.ano);
  entrada.getRange(numeroLinha, COL.LINK_ANUNCIO).setValue(candidato.link);
  entrada.getRange(numeroLinha, COL.TIPO_BASE).setValue(candidato.tipoBase);
  entrada.getRange(numeroLinha, COL.VERSAO).setValue(candidato.versao);
  entrada.getRange(numeroLinha, COL.TYPE).setValue(candidato.type);
  entrada.getRange(numeroLinha, COL.ID_ADMIX).setValue(candidato.idAdmix);
  entrada.getRange(numeroLinha, COL.NOME_REVENDA).setValue(candidato.nomeRevenda);
  entrada.getRange(numeroLinha, COL.REV_DDD).setValue(candidato.revDDD);
  entrada.getRange(numeroLinha, COL.VALOR_ANUNCIO).setValue(candidato.valorAnuncio);
  entrada.getRange(numeroLinha, COL.CIDADE).setValue(candidato.cidade);
  entrada.getRange(numeroLinha, COL.STATUS).setValue(STATUS_PENDENTE);
  entrada.getRange(numeroLinha, COL.DATA_ENVIO_RPA).clearContent();
  // Recarimba com o candidato novo (marca/link podem ter mudado no rematch).
  carimbarTipoVeiculo(entrada, numeroLinha, candidato.marca, candidato.link, linha[COL.TIPO_VEICULO - 1]);

  const matchOriginal = desejado.marca + " " + desejado.modelo + " " + desejado.ano;
  const matchNovo = candidato.marca + " " + candidato.modelo + " " + candidato.ano;

  getAbaRematch().appendRow([
    new Date(),
    linha[COL.NOME - 1],
    linha[COL.TELEFONE - 1],
    linha[COL.EMAIL - 1],
    linha[COL.CPF - 1],
    ddd,
    status + " (" + origem + ")",
    matchOriginal,
    matchNovo,
    candidato.nomeRevenda,
    candidato.cidade,
    candidato.link,
    protocolo,
    "Pendente",
    candidato.codigo,
  ]);

  registrarEntregaPrioritaria_("Receptivo", candidato.idAdmix, candidato.nomeRevenda, protocolo, linha[COL.NOME - 1]);

  jaTentados[protocolo] = true;
  contagemRevenda[candidato.nomeRevenda] = (contagemRevenda[candidato.nomeRevenda] || 0) + 1;
  if (codigosJaTentadosPorProtocolo) {
    if (!codigosJaTentadosPorProtocolo[protocolo]) codigosJaTentadosPorProtocolo[protocolo] = new Set();
    codigosJaTentadosPorProtocolo[protocolo].add(candidato.codigo);
  }

  return {
    sucesso: true,
    mensagem: "Novo match: " + candidato.marca + " " + candidato.modelo + " (" + candidato.ano + ") — " + candidato.nomeRevenda,
    novoStatus: STATUS_PENDENTE,
  };
}

// Botão "Reprocessar" (individual) do dashboard — reprocessa só o protocolo
// informado. Usada pelo Web App via doPost(action=refreshMatch).
function refreshMatchManual(protocolo) {
  protocolo = String(protocolo || "").trim();
  if (!protocolo) return { sucesso: false, erro: "Protocolo vazio" };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  if (!entrada) return { sucesso: false, erro: "Aba Entrada não encontrada" };

  const lastRow = entrada.getLastRow();
  if (lastRow < 2) return { sucesso: false, erro: "Aba Entrada vazia" };

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  let idx = -1;
  for (let i = 0; i < dados.length; i++) {
    if (String(dados[i][COL.PROTOCOLO - 1] || "").trim() === protocolo) { idx = i; break; }
  }
  if (idx === -1) return { sucesso: false, erro: "Protocolo não encontrado" };

  const linha = dados[idx];
  const status = String(linha[COL.STATUS - 1] || "").trim();
  if (status !== STATUS_ERRO && status !== STATUS_SEM_MATCH) {
    return { sucesso: false, erro: "Status \"" + status + "\" não é elegível pra rematch (só ERRO_RPA ou Codigo_Sem_Match)." };
  }

  // A partir de 15/09, a pedido do Daniel: o botão individual SEMPRE faz mais
  // uma tentativa, não importa quantas vezes esse protocolo já apareceu antes
  // na aba Rematch (histórico de sucesso OU de falha de antes desse ajuste).
  // Isso importa principalmente porque o estoque muda com o tempo — um lead
  // que falhou ontem pode ter candidato hoje. `jaTentados` aqui é só um mapa
  // vazio (nenhum histórico é consultado pra bloquear nada); ainda é passado
  // pra `tentarRematchLinha` porque a função usa esse objeto pra registrar a
  // tentativa atual internamente.
  const jaTentados = {};
  const contagemRevenda = contarRematchPorRevenda();
  const idsCredicarro = carregarIdsCredicarro();
  const estoque = carregarEstoqueArray();
  // Histórico de anúncios que ESSE protocolo específico já tentou antes (não
  // só o último) — 15/09, a pedido do Daniel — pra nunca oferecer o mesmo de
  // novo pro mesmo lead.
  const codigosJaTentadosPorProtocolo = carregarCodigosJaTentadosPorProtocolo();
  const numeroLinha = idx + 2;

  return tentarRematchLinha(entrada, numeroLinha, linha, status, jaTentados, contagemRevenda, idsCredicarro, "manual", estoque, undefined, codigosJaTentadosPorProtocolo);
}

// Botão "Rematch em Massa" do dashboard — roda a mesma tentativa pra TODOS os
// leads travados em Erro_RPA/Codigo_Sem_Match que ainda não tiveram nenhuma
// tentativa de rematch registrada. Usada pelo Web App via
// doPost(action=refreshMatchEmMassa).
// Limite de leads processados por chamada. Necessário desde que
// Estoque_base_Dados passou a ter o estoque real (~146 mil linhas): mesmo
// carregando o estoque uma única vez (não mais um recarregamento por lead —
// ver comentário em buscarCandidatoRematch), processar dezenas de leads numa
// só execução do Apps Script pode chegar perto do limite de 6 min de execução
// do Web App e a chamada cai como "Failed to fetch" no navegador, sem nenhuma
// resposta. Processando em lotes, cada chamada sempre responde a tempo; o
// dashboard chama de novo automaticamente enquanto sobrar gente (campo
// "restantes" abaixo).
const LIMITE_MASSA_POR_CHAMADA = 60;

// Normaliza o parâmetro "plataforma" do Rematch em Massa (15/09, a pedido do
// Daniel) pro valor já usado na coluna Tipo_Veiculo. "" (string vazia) quer
// dizer "sem filtro" (AMBOS) — processa qualquer plataforma, inclusive leads
// ainda não classificados ("-").
function normalizarPlataformaMassa(plataforma) {
  const p = String(plataforma || "").trim().toUpperCase();
  if (p === "UBR" || p === "USADOSBR") return TIPO_VEICULO_CARRO;
  if (p === "MOTO" || p === "MOTO.COM.BR") return TIPO_VEICULO_MOTO;
  return ""; // AMBOS, vazio ou valor desconhecido -> sem filtro de plataforma
}

// Normaliza o parâmetro "rangeAno" do Rematch em Massa pra 1, 2 ou 3 —
// qualquer coisa fora disso (ausente, inválido) cai no padrão TOLERANCIA_ANO.
function normalizarRangeAnoMassa(rangeAno) {
  const n = parseInt(rangeAno, 10);
  if (n === 1 || n === 2 || n === 3) return n;
  return TOLERANCIA_ANO;
}

// offsetInicial (23/09, a pedido do Daniel): índice (0-based, dentro de
// `dados`) de onde essa chamada deve COMEÇAR a percorrer a aba Entrada.
// Sem isso, toda chamada recomeçava do topo da planilha (i = 0) -- e como uma
// linha que falha o rematch (sem candidato no estoque) NUNCA muda de status,
// ela continua elegível pra sempre. Resultado: se existem mais de
// LIMITE_MASSA_POR_CHAMADA linhas travadas logo no início da planilha que
// simplesmente não têm candidato (ex.: marca/DDD raro), TODA chamada gastava
// o lote inteiro reprocessando essas MESMAS linhas, e (1) o loop do dashboard
// nunca convergia (chamava pra sempre, "restantes" nunca ia a zero, e o
// contador "Processados X até agora" subia sem parar -- é o "fica carregando
// 240... 500" que o Daniel reportou); (2) linhas mais NOVAS na planilha
// (inclusive leads antigos por data, tipo 16/09, que ficam no meio/fim da
// aba Entrada por causa da ordem de inserção) nunca eram sequer tentadas,
// porque o lote sempre "empacava" nas primeiras linhas problemáticas.
// A correção: o backend devolve `proximoOffset` (onde parou) e o dashboard
// manda esse valor de volta na próxima chamada, garantindo que cada chamada
// avança pra frente na planilha -- uma passada completa sempre termina em
// no máximo ceil(elegíveis / LIMITE_MASSA_POR_CHAMADA) chamadas.
function refreshMatchEmMassa(plataforma, rangeAno, offsetInicial, paramsPeriodo) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName(ABA_ENTRADA);
  if (!entrada) return { sucesso: false, erro: "Aba Entrada não encontrada" };

  const lastRow = entrada.getLastRow();
  if (lastRow < 2) {
    return { sucesso: true, processados: 0, sucessoQtd: 0, semMatchQtd: 0, restantes: 0, resultados: [] };
  }

  // Plataforma (UBR/MOTO/AMBOS) e Range de ano (±1/±2/±3) — 15/09, a pedido
  // do Daniel: os dois valem só pra essa execução do Rematch em Massa, nunca
  // mudam o padrão do sistema (o automático e o Reprocessar individual
  // continuam sempre em ±TOLERANCIA_ANO, sem filtro de plataforma).
  const plataformaAlvo = normalizarPlataformaMassa(plataforma);
  const toleranciaAno = normalizarRangeAnoMassa(rangeAno);
  // Trava de período (08/12/2026, a pedido do Daniel): por segurança, sem
  // parâmetro vale só leads dos últimos 30 dias (inclusive quando chamado pelo
  // agendamento das 11h/14h/18h). Período maior ou personalizado só quando o
  // dashboard manda, depois do pop-up de aviso. Ver TravaPeriodoMassa.gs.
  const periodoMassa = lerPeriodoMassa_(paramsPeriodo);

  const dados = entrada.getRange(2, 1, lastRow - 1, CABECALHO_ENTRADA.length).getValues();
  // A partir de 15/09, a pedido do Daniel: "Rematch em Massa" SEMPRE tenta de
  // novo TODOS os leads elegíveis por status, não importa quantas vezes já
  // apareceram na aba Rematch antes (histórico de sucesso OU de falha de
  // antes desse ajuste). Motivo: o estoque muda com o tempo — um lead que
  // falhou semana passada pode ter candidato hoje, e a regra antiga de "só
  // uma tentativa pra sempre" deixava esses leads presos permanentemente
  // mesmo com estoque novo chegando. `jaTentados` fica só um mapa em memória
  // pra esse lote (nunca lido de histórico), usado só pra passar adiante pra
  // `tentarRematchLinha`.
  const jaTentados = {};
  const contagemRevenda = contarRematchPorRevenda();
  const idsCredicarro = carregarIdsCredicarro();
  // Carrega o estoque UMA VEZ pra esse lote inteiro (ver comentário em
  // buscarCandidatoRematch) — o ganho de não reler ~146 mil linhas por lead é
  // o que faz o limite de lote acima ser suficiente.
  const estoque = carregarEstoqueArray();
  // Histórico de anúncios já tentados por protocolo (15/09, a pedido do
  // Daniel) — carregado uma vez pro lote inteiro, igual ao estoque.
  const codigosJaTentadosPorProtocolo = carregarCodigosJaTentadosPorProtocolo();

  let sucesso = 0, semMatch = 0, processadosNesseLote = 0;
  const resultados = [];
  const inicio = Math.max(0, parseInt(offsetInicial, 10) || 0);

  for (let i = inicio; i < dados.length; i++) {
    const linha = dados[i];
    const status = String(linha[COL.STATUS - 1] || "").trim();
    if (status !== STATUS_ERRO && status !== STATUS_SEM_MATCH) continue;
    if (plataformaAlvo && String(linha[COL.TIPO_VEICULO - 1] || "").trim() !== plataformaAlvo) continue;
    if (!dentroDoPeriodoMassa_(linha, periodoMassa)) continue;

    const protocolo = String(linha[COL.PROTOCOLO - 1] || "").trim();
    if (!protocolo) continue;

    if (processadosNesseLote >= LIMITE_MASSA_POR_CHAMADA) {
      // Bateu o limite desse lote: pra saber quantos ainda faltam (pro
      // dashboard decidir se chama de novo), só CONTA o resto sem processar —
      // não gasta tempo de execução com isso. Aplica o mesmo filtro de
      // plataforma, senão "restantes" contaria gente que nem entra nesse
      // filtro. `proximoOffset` = i (onde parou) -- o dashboard manda esse
      // valor de volta na próxima chamada, pra ela continuar dali em vez de
      // recomeçar do topo (ver comentário grande acima da função).
      let restantes = 0;
      for (let j = i; j < dados.length; j++) {
        const l = dados[j];
        const st = String(l[COL.STATUS - 1] || "").trim();
        if (st !== STATUS_ERRO && st !== STATUS_SEM_MATCH) continue;
        if (plataformaAlvo && String(l[COL.TIPO_VEICULO - 1] || "").trim() !== plataformaAlvo) continue;
        if (!dentroDoPeriodoMassa_(l, periodoMassa)) continue; // mesmo filtro de período, senão "restantes" nunca zera
        if (!String(l[COL.PROTOCOLO - 1] || "").trim()) continue;
        restantes++;
      }
      return {
        sucesso: true,
        processados: sucesso + semMatch,
        sucessoQtd: sucesso,
        semMatchQtd: semMatch,
        restantes: restantes,
        proximoOffset: i,
        resultados: resultados.slice(0, 50),
      };
    }

    const numeroLinha = i + 2;
    const resultado = tentarRematchLinha(entrada, numeroLinha, linha, status, jaTentados, contagemRevenda, idsCredicarro, "massa", estoque, toleranciaAno, codigosJaTentadosPorProtocolo);
    processadosNesseLote++;

    if (resultado.sucesso) {
      sucesso++;
      resultados.push({ protocolo: protocolo, resultado: "✅ " + resultado.mensagem });
    } else {
      semMatch++;
      resultados.push({ protocolo: protocolo, resultado: "❌ " + resultado.erro });
    }
  }

  return {
    sucesso: true,
    processados: sucesso + semMatch,
    sucessoQtd: sucesso,
    semMatchQtd: semMatch,
    restantes: 0,
    proximoOffset: dados.length,
    resultados: resultados.slice(0, 50), // só os primeiros 50, pra não pesar a resposta
  };
}


// Roda as 3 etapas em sequência: dispara pros aprovados novos, resolve
// interações pendentes, atualiza o Funil_Site.
function processarFluxoSite() {
  const r1 = processarSimulacoesSite();
  const r2 = processarInteracoesSite();
  const r3 = atualizarFunilSite();
  return r1 + "\n" + r2 + "\n" + r3;
}

function instalarGatilhoFuncilSite() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "processarFluxoSite") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("processarFluxoSite").timeBased().everyMinutes(10).create();
  const resultado = processarFluxoSite();
  return "Gatilho do Funil Site instalado (a cada 10 min). Primeira rodada: " + resultado;
}