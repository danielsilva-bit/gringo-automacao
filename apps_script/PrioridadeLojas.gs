// =====================================================================
// Lojas prioritárias no match — prioridade por loja (08/12/2026, v2)
// Colar este bloco inteiro no Code.gs, fora de qualquer outra função.
// (Substitui a versão anterior deste mesmo arquivo, se já tiver colado.)
//
// Prioridade de cada loja:
//   1 = Acima de todos   (vence até a Credicarro)
//   2 = Pós Credicarro   (logo depois da Credicarro)
//   3 = Padrão           (igual às demais lojas)
// Ordem final do desempate: 1 -> Credicarro -> 2 -> 3 e demais.
// Loja em OFF, ou a chave geral desligada, = sem prioridade (a regra da
// Credicarro continua valendo do jeito de hoje).
// As regras fixas do match (marca, modelo, ano, DDD, faixa de valor do
// Ativo) não mudam: a prioridade só desempata entre candidatos válidos.
//
// Abas (criadas sozinhas no 1º uso):
//   lojas_Prioritarias          cadastro
//   lojas_Prioritarias_Log      quem mudou o quê e quando
//   lojas_Prioritarias_Entregas leads em que a prioridade decidiu a loja
// =====================================================================
const ABA_LOJAS_PRIORITARIAS = 'lojas_Prioritarias';
const ABA_LOJAS_PRIORITARIAS_LOG = 'lojas_Prioritarias_Log';
const ABA_LOJAS_PRIORITARIAS_ENTREGAS = 'lojas_Prioritarias_Entregas';
const CAB_LOJAS_PRIO = ['ID loja', 'Prioridade', 'ON/OFF', 'Nome loja', 'CNPJ', 'UBR/Moto', 'Grupo', 'Preenchido automaticamente', 'Atualizado em'];
const CAB_LOJAS_PRIO_LOG = ['Data', 'Quem', 'ID loja', 'Campo', 'De', 'Para', 'Origem'];
const CAB_LOJAS_PRIO_ENTREGAS = ['Data', 'Jornada', 'ID loja', 'Loja', 'Prioridade usada', 'Lead', 'Cliente'];
const PROP_PRIORIDADE_GERAL = 'PRIORIDADE_LOJAS_LIGADA';
const ROTULO_PRIORIDADE = { '1': '1 Acima de todos', '2': '2 Pós Credicarro', '3': '3 Padrão' };
const CAMPOS_AUTO_PRIO = ['nome', 'cnpj', 'plataforma', 'grupo'];
const ROTULO_CAMPO_PRIO = { prioridade: 'Prioridade', on: 'ON/OFF', nome: 'Nome loja', cnpj: 'CNPJ', plataforma: 'UBR/Moto', grupo: 'Grupo' };
const LIMITE_LOG_DASH = 300;
const LIMITE_ENTREGAS_DASH = 200;

let CACHE_CONFIG_PRIORIDADE_ = null; // vale só durante uma execução

// ---------- utilidades ----------
function normalizarIdLojaPrio_(v) {
  let s = String(v == null ? '' : v).trim();
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  return s;
}
function normalizarPrioridade_(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s === '1' || s.indexOf('acima') >= 0) return '1';
  if (s === '2' || s.indexOf('pós') >= 0 || s.indexOf('pos') >= 0) return '2';
  if (s === '3' || s.indexOf('padr') >= 0) return '3';
  return null;
}
function normalizarOnOff_(v, padrao) {
  if (v === true) return true;
  if (v === false) return false;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return padrao;
  if (['on', 'sim', 's', 'ativo', 'ativa', 'ligado', 'ligada', '1', 'true'].indexOf(s) >= 0) return true;
  if (['off', 'não', 'nao', 'n', 'inativo', 'inativa', 'desligado', 'desligada', '0', 'false'].indexOf(s) >= 0) return false;
  return padrao;
}
function normalizarPlataformaPrio_(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (s.indexOf('moto') >= 0) return 'Moto';
  if (s === 'ubr' || s.indexOf('usados') >= 0) return 'UBR';
  return '';
}
function textoPrio_(v) { return String(v == null ? '' : v).trim(); }
function agoraPrio_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm:ss');
}
function obterAbaPrio_(nome, cabecalho) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let aba = ss.getSheetByName(nome);
  if (!aba) aba = ss.insertSheet(nome);
  if (aba.getLastRow() < 1 || textoPrio_(aba.getRange(1, 1).getValue()) === '') {
    aba.getRange(1, 1, 1, cabecalho.length).setValues([cabecalho]).setFontWeight('bold');
  }
  return aba;
}
// Mapa nome-do-cabeçalho (minúsculo) -> índice da coluna (0-based)
function indicesCabecalhoPrio_(aba) {
  const mapa = {};
  if (!aba || aba.getLastColumn() < 1) return mapa;
  aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].forEach(function (h, i) {
    const k = textoPrio_(h).toLowerCase();
    if (k && mapa[k] === undefined) mapa[k] = i;
  });
  return mapa;
}

// ---------- leitura do cadastro ----------
function lerPrioridadeGeralLigada_() {
  return PropertiesService.getScriptProperties().getProperty(PROP_PRIORIDADE_GERAL) !== 'NAO';
}

function lerLojasPrioritarias_() {
  const aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_LOJAS_PRIORITARIAS);
  if (!aba || aba.getLastRow() < 2) return [];
  const valores = aba.getRange(2, 1, aba.getLastRow() - 1, CAB_LOJAS_PRIO.length).getValues();
  const lojas = [];
  valores.forEach(function (l) {
    const id = normalizarIdLojaPrio_(l[0]);
    if (!id) return;
    const auto = textoPrio_(l[7]).toLowerCase().split(',').map(function (x) { return x.trim(); });
    lojas.push({
      id: id,
      prioridade: normalizarPrioridade_(l[1]) || '3',
      on: normalizarOnOff_(l[2], true),
      nome: textoPrio_(l[3]),
      cnpj: textoPrio_(l[4]),
      plataforma: normalizarPlataformaPrio_(l[5]),
      grupo: textoPrio_(l[6]) || '-',
      auto: {
        nome: auto.indexOf('nome') >= 0, cnpj: auto.indexOf('cnpj') >= 0,
        plataforma: auto.indexOf('plataforma') >= 0, grupo: auto.indexOf('grupo') >= 0
      },
      atualizadoEm: textoPrio_(l[8])
    });
  });
  return lojas;
}

// ---------- uso no match ----------
// Config usada pelo match: chave geral + mapa id -> '1' | '2' (só lojas ON).
function carregarConfigPrioridade_() {
  if (CACHE_CONFIG_PRIORIDADE_) return CACHE_CONFIG_PRIORIDADE_;
  const mapa = {};
  const ligado = lerPrioridadeGeralLigada_();
  if (ligado) {
    lerLojasPrioritarias_().forEach(function (l) {
      if (l.on && (l.prioridade === '1' || l.prioridade === '2')) mapa[l.id] = l.prioridade;
    });
  }
  CACHE_CONFIG_PRIORIDADE_ = { ligado: ligado, prioridadePorId: mapa };
  return CACHE_CONFIG_PRIORIDADE_;
}

// '1', '2' ou '' (sem prioridade ativa)
function prioridadeAtivaDaLoja_(idAdmix) {
  return carregarConfigPrioridade_().prioridadePorId[normalizarIdLojaPrio_(idAdmix)] || '';
}

function lojaEhPrioritaria_(idAdmix) {
  return prioridadeAtivaDaLoja_(idAdmix) !== '';
}

// Posição no desempate (menor vem antes):
// 0 = prioridade 1 | 1 = Credicarro | 2 = prioridade 2 | 3 = demais
// ehCredicarro: o mesmo booleano que o match já calcula hoje.
function chavePrioridadeLoja_(idAdmix, ehCredicarro) {
  const p = prioridadeAtivaDaLoja_(idAdmix);
  if (p === '1') return 0;
  if (ehCredicarro) return 1;
  if (p === '2') return 2;
  return 3;
}

// Chamar logo depois que o match escolher a loja (Receptivo e Ativo).
// Só registra quando a loja escolhida tem prioridade 1 ou 2 ativa.
function registrarEntregaPrioritaria_(jornada, idAdmix, nomeLoja, lead, cliente) {
  try {
    const p = prioridadeAtivaDaLoja_(idAdmix);
    if (!p) return;
    const aba = obterAbaPrio_(ABA_LOJAS_PRIORITARIAS_ENTREGAS, CAB_LOJAS_PRIO_ENTREGAS);
    const linha = aba.getLastRow() + 1;
    aba.getRange(linha, 1, 1, CAB_LOJAS_PRIO_ENTREGAS.length).setNumberFormat('@').setValues([[
      agoraPrio_(), textoPrio_(jornada), normalizarIdLojaPrio_(idAdmix), textoPrio_(nomeLoja),
      ROTULO_PRIORIDADE[p], textoPrio_(lead), textoPrio_(cliente)
    ]]);
  } catch (err) {
    // registro é auxiliar: nunca pode derrubar o match
    console.log('registrarEntregaPrioritaria_ falhou: ' + err);
  }
}

// ---------- preenchimento automático ----------
// Procura nome, plataforma, CNPJ e grupo pelo Id_Admix: primeiro na aba
// Entrada (leads já recebidos), depois no Estoque_base_Dados. CNPJ e Grupo
// só são preenchidos se alguma dessas abas tiver colunas com esses nomes.
function buscarInfoLojas_(ids, usarEstoque) {
  const faltam = {};
  ids.forEach(function (id) { if (id) faltam[normalizarIdLojaPrio_(id)] = true; });
  const achados = {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const fontes = [{ aba: 'Entrada' }];
  if (usarEstoque !== false) fontes.push({ aba: 'Estoque_base_Dados' }); // ~146 mil linhas: só ao salvar/buscar
  fontes.forEach(function (f) {
    if (Object.keys(faltam).length === 0) return;
    const aba = ss.getSheetByName(f.aba);
    if (!aba || aba.getLastRow() < 2) return;
    const idx = indicesCabecalhoPrio_(aba);
    const cId = idx['id_admix'];
    if (cId === undefined) return;
    const cols = {
      nome: idx['nome_revenda'], plataforma: idx['tipo_veiculo'],
      cnpj: idx['cnpj'] !== undefined ? idx['cnpj'] : idx['cnpj_revenda'],
      grupo: idx['grupo'] !== undefined ? idx['grupo'] : idx['grupo_revenda']
    };
    const cMarca = idx['marca'], cLink = idx['link_anuncio'];
    const usadas = [cId, cMarca, cLink].concat(Object.keys(cols).map(function (k) { return cols[k]; })).filter(function (c) { return c !== undefined; });
    const ultimaCol = Math.max.apply(null, usadas) + 1;
    const dados = aba.getRange(2, 1, aba.getLastRow() - 1, ultimaCol).getValues();
    for (let i = dados.length - 1; i >= 0; i--) { // de baixo pra cima = mais recente primeiro
      const id = normalizarIdLojaPrio_(dados[i][cId]);
      if (!id || !faltam[id]) continue;
      const atual = achados[id] || {};
      CAMPOS_AUTO_PRIO.forEach(function (campo) {
        if (atual[campo] || cols[campo] === undefined) return;
        let v = textoPrio_(dados[i][cols[campo]]);
        if (campo === 'plataforma') v = normalizarPlataformaPrio_(v);
        if (v) atual[campo] = v;
      });
      // Estoque não tem Tipo_Veiculo: deduz pela marca/link, mesma regra do Código.gs
      if (!atual.plataforma && cols.plataforma === undefined && typeof classificarTipoVeiculo === 'function' && (cMarca !== undefined || cLink !== undefined)) {
        const tipo = classificarTipoVeiculo(cMarca !== undefined ? dados[i][cMarca] : '', cLink !== undefined ? dados[i][cLink] : '');
        const plat = normalizarPlataformaPrio_(tipo);
        if (plat) atual.plataforma = plat;
      }
      achados[id] = atual;
      if (atual.nome && atual.plataforma && (cols.cnpj === undefined || atual.cnpj) && (cols.grupo === undefined || atual.grupo)) delete faltam[id];
      if (Object.keys(faltam).length === 0) break;
    }
  });
  return achados;
}

// Completa só campos vazios; o que foi digitado nunca é trocado.
function completarLojasAutomaticamente_(lojas, usarEstoque) {
  const precisam = lojas.filter(function (l) {
    return !l.nome || !l.plataforma || !l.cnpj || !l.grupo || l.grupo === '-';
  }).map(function (l) { return l.id; });
  if (!precisam.length) return lojas;
  const info = buscarInfoLojas_(precisam, usarEstoque);
  lojas.forEach(function (l) {
    const achado = info[l.id];
    if (!achado) return;
    l.auto = l.auto || {};
    CAMPOS_AUTO_PRIO.forEach(function (campo) {
      const vazio = campo === 'grupo' ? (!l.grupo || l.grupo === '-') : !l[campo];
      if (vazio && achado[campo]) { l[campo] = achado[campo]; l.auto[campo] = true; }
    });
  });
  return lojas;
}

// ---------- históricos ----------
function lerUltimasLinhas_(nomeAba, nCol, limite) {
  const aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nomeAba);
  if (!aba || aba.getLastRow() < 2) return [];
  const total = aba.getLastRow() - 1;
  const n = Math.min(total, limite);
  return aba.getRange(aba.getLastRow() - n + 1, 1, n, nCol).getDisplayValues().reverse();
}

// Leads entregues por loja: Receptivo pela aba Entrada (Id_Admix + status
// Enviado/Enviado_Rematch, histórico completo) e Ativo pela aba de entregas
// (só a partir da ativação, pois o histórico do Ativo não guarda o ID).
function resumoEntregasPorLoja_(ids) {
  const quer = {};
  ids.forEach(function (id) { quer[id] = true; });
  const res = {};
  const inicio30 = new Date(); inicio30.setHours(0, 0, 0, 0); inicio30.setDate(inicio30.getDate() - 29);
  const somar = function (id, data) {
    const r = res[id] || (res[id] = { total: 0, ult30: 0, ultima: '' , ultimaData: null });
    r.total++;
    if (data && data >= inicio30) r.ult30++;
    if (data && (!r.ultimaData || data > r.ultimaData)) {
      r.ultimaData = data;
      r.ultima = Utilities.formatDate(data, Session.getScriptTimeZone() || 'America/Sao_Paulo', 'dd/MM/yyyy');
    }
  };
  const paraData = function (v) {
    if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) return v;
    const m = String(v || '').match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const entrada = ss.getSheetByName('Entrada');
  if (entrada && entrada.getLastRow() >= 2) {
    const idx = indicesCabecalhoPrio_(entrada);
    const cId = idx['id_admix'], cSt = idx['status'], cTs = idx['data'] !== undefined ? idx['data'] : idx['timestamp'];
    if (cId !== undefined && cSt !== undefined) {
      const ultimaCol = Math.max(cId, cSt, cTs === undefined ? 0 : cTs) + 1;
      entrada.getRange(2, 1, entrada.getLastRow() - 1, ultimaCol).getValues().forEach(function (l) {
        const id = normalizarIdLojaPrio_(l[cId]);
        const st = textoPrio_(l[cSt]);
        if (!quer[id] || (st !== 'Enviado' && st !== 'Enviado_Rematch')) return;
        const chave = cTs === undefined ? '' : (typeof formatarDiaChave === 'function' ? formatarDiaChave(l[cTs]) : '');
        somar(id, /^\d{4}-\d{2}-\d{2}$/.test(chave) ? new Date(+chave.slice(0, 4), +chave.slice(5, 7) - 1, +chave.slice(8, 10)) : paraData(l[cTs]));
      });
    }
  }
  const ent = ss.getSheetByName(ABA_LOJAS_PRIORITARIAS_ENTREGAS);
  if (ent && ent.getLastRow() >= 2) {
    ent.getRange(2, 1, ent.getLastRow() - 1, 3).getValues().forEach(function (l) {
      const id = normalizarIdLojaPrio_(l[2]);
      if (quer[id] && textoPrio_(l[1]) === 'Ativo') somar(id, paraData(l[0]));
    });
  }
  Object.keys(res).forEach(function (id) { delete res[id].ultimaData; });
  return res;
}

function mascararLeadPrio_(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  return d ? '...' + d.slice(-4) : '';
}

// ---------- endpoints do dashboard ----------
function getPrioridade_() {
  // Na leitura do dashboard só olha a aba Entrada (leve); o estoque inteiro é
  // consultado ao salvar e ao adicionar uma loja pelo ID.
  const lojas = completarLojasAutomaticamente_(lerLojasPrioritarias_(), false);
  const log = lerUltimasLinhas_(ABA_LOJAS_PRIORITARIAS_LOG, CAB_LOJAS_PRIO_LOG.length, LIMITE_LOG_DASH).map(function (l) {
    return { data: l[0], quem: l[1], id: l[2], campo: l[3], de: l[4], para: l[5], origem: l[6] };
  });
  const entregas = lerUltimasLinhas_(ABA_LOJAS_PRIORITARIAS_ENTREGAS, CAB_LOJAS_PRIO_ENTREGAS.length, LIMITE_ENTREGAS_DASH).map(function (l) {
    // O dashboard é público (DASH_TOKEN fica no código da página): nunca manda
    // nome do cliente nem protocolo/CPF completo -- só o final, para conferir
    // na planilha (aba lojas_Prioritarias_Entregas tem o registro completo).
    return { data: l[0], jornada: l[1], id: l[2], loja: l[3], prioridade: l[4], lead: mascararLeadPrio_(l[5]) };
  });
  return {
    sucesso: true,
    ligado: lerPrioridadeGeralLigada_(),
    lojas: lojas,
    log: log,
    entregas: entregas,
    resumoEntregas: resumoEntregasPorLoja_(lojas.map(function (l) { return l.id; }))
  };
}

function buscarLojaPrio_(e) {
  const id = normalizarIdLojaPrio_(e && e.parameter && e.parameter.id);
  if (!id) return { sucesso: false, erro: 'ID vazio' };
  const info = buscarInfoLojas_([id])[id] || {};
  return { sucesso: true, id: id, encontrada: Object.keys(info).length > 0, info: info };
}

function salvarPrioridade_(e) {
  let dados;
  try {
    dados = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return { sucesso: false, erro: 'conteúdo inválido (não é JSON)' };
  }
  if (!Array.isArray(dados.lojas)) return { sucesso: false, erro: 'lista de lojas ausente' };
  const quem = textoPrio_(dados.quem).slice(0, 60) || 'Sem nome';
  const ligado = dados.ligado !== false;

  const vistos = {};
  const novas = [];
  for (let i = 0; i < dados.lojas.length; i++) {
    const l = dados.lojas[i] || {};
    const id = normalizarIdLojaPrio_(l.id);
    if (!id) return { sucesso: false, erro: 'loja sem ID na posição ' + (i + 1) };
    if (vistos[id]) return { sucesso: false, erro: 'ID repetido: ' + id };
    vistos[id] = true;
    const prioridade = normalizarPrioridade_(l.prioridade);
    if (!prioridade) return { sucesso: false, erro: 'prioridade inválida na loja ' + id + ' (use 1, 2 ou 3)' };
    const auto = l.auto || {};
    novas.push({
      id: id, prioridade: prioridade, on: normalizarOnOff_(l.on, true),
      nome: textoPrio_(l.nome), cnpj: textoPrio_(l.cnpj),
      plataforma: normalizarPlataformaPrio_(l.plataforma), grupo: textoPrio_(l.grupo) || '-',
      auto: { nome: !!auto.nome, cnpj: !!auto.cnpj, plataforma: !!auto.plataforma, grupo: !!auto.grupo },
      origem: ['Manual', 'Massa', 'CSV'].indexOf(l.origem) >= 0 ? l.origem : 'Manual'
    });
  }
  completarLojasAutomaticamente_(novas);

  const trava = LockService.getScriptLock();
  if (!trava.tryLock(20000)) return { sucesso: false, erro: 'outra gravação em andamento, tente de novo' };
  try {
    const antes = {};
    lerLojasPrioritarias_().forEach(function (l) { antes[l.id] = l; });
    const ligadoAntes = lerPrioridadeGeralLigada_();
    const agora = agoraPrio_();
    const log = [];
    const fmt = function (campo, v) {
      if (campo === 'prioridade') return ROTULO_PRIORIDADE[v] || v;
      if (campo === 'on') return v ? 'ON' : 'OFF';
      return v === '' ? '(vazio)' : v;
    };

    if (ligado !== ligadoAntes) log.push([agora, quem, '(todas)', 'Chave geral', ligadoAntes ? 'Ligada' : 'Desligada', ligado ? 'Ligada' : 'Desligada', 'Manual']);
    novas.forEach(function (n) {
      const a = antes[n.id];
      if (!a) {
        log.push([agora, quem, n.id, 'Loja incluída', '', fmt('prioridade', n.prioridade) + ' · ' + fmt('on', n.on), n.origem]);
        return;
      }
      ['prioridade', 'on', 'nome', 'cnpj', 'plataforma', 'grupo'].forEach(function (campo) {
        if (String(a[campo]) === String(n[campo])) return;
        if (CAMPOS_AUTO_PRIO.indexOf(campo) >= 0 && n.auto[campo] && !a[campo]) return; // preenchimento automático não polui o log
        log.push([agora, quem, n.id, ROTULO_CAMPO_PRIO[campo], fmt(campo, a[campo]), fmt(campo, n[campo]), n.origem]);
      });
    });
    const removidasOrigem = {};
    (dados.removidas || []).forEach(function (r) { if (r && r.id) removidasOrigem[normalizarIdLojaPrio_(r.id)] = r.origem; });
    Object.keys(antes).forEach(function (id) {
      if (!vistos[id]) log.push([agora, quem, id, 'Loja removida', fmt('prioridade', antes[id].prioridade), '', removidasOrigem[id] || 'Manual']);
    });

    const aba = obterAbaPrio_(ABA_LOJAS_PRIORITARIAS, CAB_LOJAS_PRIO);
    const nCol = CAB_LOJAS_PRIO.length;
    aba.getRange(1, 1, 1, nCol).setValues([CAB_LOJAS_PRIO]).setFontWeight('bold');
    if (aba.getLastRow() > 1) aba.getRange(2, 1, aba.getLastRow() - 1, nCol).clearContent();
    if (novas.length) {
      const linhas = novas.map(function (n) {
        const a = antes[n.id];
        const mudou = !a || ['prioridade', 'on', 'nome', 'cnpj', 'plataforma', 'grupo'].some(function (c) { return String(a[c]) !== String(n[c]); });
        const autoTxt = CAMPOS_AUTO_PRIO.filter(function (c) { return n.auto[c]; }).join(', ');
        return [n.id, n.prioridade, n.on ? 'ON' : 'OFF', n.nome, n.cnpj, n.plataforma, n.grupo, autoTxt, mudou ? agora : (a.atualizadoEm || agora)];
      });
      const faixa = aba.getRange(2, 1, linhas.length, nCol);
      faixa.setNumberFormat('@'); // ID e CNPJ como texto: não perde zero nem vira notação científica
      faixa.setValues(linhas);
    }
    if (log.length) {
      const abaLog = obterAbaPrio_(ABA_LOJAS_PRIORITARIAS_LOG, CAB_LOJAS_PRIO_LOG);
      abaLog.getRange(abaLog.getLastRow() + 1, 1, log.length, CAB_LOJAS_PRIO_LOG.length).setNumberFormat('@').setValues(log);
    }
    PropertiesService.getScriptProperties().setProperty(PROP_PRIORIDADE_GERAL, ligado ? 'SIM' : 'NAO');
    CACHE_CONFIG_PRIORIDADE_ = null;
    return { sucesso: true, total: novas.length, alteracoes: log.length };
  } finally {
    trava.releaseLock();
  }
}

// ---------------------------------------------------------------------
// JÁ LIGADO no Código.gs entregue em 08/12 (doGet, doPost, as duas
// ordenações, os 4 registros de entrega e lojaPrioritaria no getStats).
// As notas abaixo ficam só como referência.
// COMO LIGAR (6 pontos no Code.gs atual):
//
// 1) doGet, junto das outras actions (depois da checagem de token):
//      if (action === 'getPrioridade') return ContentService
//        .createTextOutput(JSON.stringify(getPrioridade_()))
//        .setMimeType(ContentService.MimeType.JSON);
//      if (action === 'buscarLojaPrio') return ContentService
//        .createTextOutput(JSON.stringify(buscarLojaPrio_(e)))
//        .setMimeType(ContentService.MimeType.JSON);
//
// 2) doPost, junto das outras actions (depois da checagem de token):
//      if (action === 'salvarPrioridade') return ContentService
//        .createTextOutput(JSON.stringify(salvarPrioridade_(e)))
//        .setMimeType(ContentService.MimeType.JSON);
//
// 3) buscarCandidatoRematch (Receptivo) e 4) buscarCandidatoSite (Ativo):
//    onde hoje o Credicarro vem primeiro na ordenação, trocar a comparação
//    de Credicarro por:
//      const pa = chavePrioridadeLoja_(a.idAdmix, a.credicarro);
//      const pb = chavePrioridadeLoja_(b.idAdmix, b.credicarro);
//      if (pa !== pb) return pa - pb;
//    (usar os nomes de campo que o código já usa; o desempate seguinte
//    continua igual.)
//
// 5) Logo depois de gravar o match escolhido (Receptivo e Ativo):
//      registrarEntregaPrioritaria_('Receptivo', idAdmix, nomeRevenda, protocolo, nomeCliente);
//      registrarEntregaPrioritaria_('Ativo', idAdmix, nomeRevenda, cpf, nomeCliente);
//
// 6) getStats, em cada item de "detalhe", ao lado de lojaCredicarro:
//      lojaPrioritaria: lojaEhPrioritaria_(idAdmix),
//
// Depois: Salvar > Implantar > Gerenciar implantações > editar >
// Nova versão (não criar implantação nova, senão a URL muda).
// ---------------------------------------------------------------------
