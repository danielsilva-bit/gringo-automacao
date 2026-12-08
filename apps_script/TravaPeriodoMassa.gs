// =====================================================================
// Trava de período do Rematch em Massa (08/12/2026)
// Padrão: só leads dos últimos 30 dias. Período maior (60, 90, 180,
// TODOS ou personalizado de/até) só quando o dashboard mandar, depois do pop-up.
// Sem o parâmetro (ex.: gatilhos 11h/14h/18h), vale sempre 30 dias.
// Colar este bloco no Code.gs, fora de qualquer outra função.
// =====================================================================
const DIAS_PADRAO_MASSA = 30;

function lerDiasMassa_(valor) {
  if (valor === undefined || valor === null || valor === '') return DIAS_PADRAO_MASSA;
  if (String(valor).trim().toUpperCase() === 'TODOS') return 0; // 0 = sem limite
  const n = parseInt(valor, 10);
  return n > 0 ? n : DIAS_PADRAO_MASSA;
}

// Primeiro dia que entra na rodada (hoje conta como 1 dos N dias).
function dataInicioMassa_(dias) {
  if (!dias) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (dias - 1));
  return d;
}

function paraDataMassa_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) return v;
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/); // 08/12/2026, 08.12.2026
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);                     // 2026-12-08
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  return null;
}

// Data do lead na aba Entrada: a coluna Data (a mesma que o dashboard e o
// Funil usam, lida com formatarDiaChave, que entende Date, "dd/mm/aaaa",
// "dd.mm.aaaa" e número de série); se estiver vazia, Data_Hora e Timestamp.
function dataDoLeadEntrada_(linha) {
  const chave = typeof formatarDiaChave === 'function' ? formatarDiaChave(linha[COL.DATA - 1]) : '';
  const viaChave = /^\d{4}-\d{2}-\d{2}$/.test(chave) ? paraDataMassa_(chave) : null;
  if (viaChave) return viaChave;
  const candidatos = [linha[COL.DATA - 1], linha[COL.DATA_HORA - 1], linha[COL.TIMESTAMP - 1]];
  for (let i = 0; i < candidatos.length; i++) {
    const d = paraDataMassa_(candidatos[i]);
    if (d) return d;
  }
  return null;
}

// Monta o período da rodada a partir dos parâmetros do dashboard.
// Retorna {inicio, fim}: datas à meia-noite, fim incluído; null = sem limite.
//   sem parâmetro / inválido  -> últimos 30 dias
//   dias=60|90|180            -> últimos N dias
//   dias=TODOS                -> sem limite
//   dias=PERSONALIZADO&de=aaaa-mm-dd&ate=aaaa-mm-dd -> esse intervalo
//   (personalizado com data faltando ou invertida volta para 30 dias)
function lerPeriodoMassa_(params) {
  params = params || {};
  if (String(params.dias || '').trim().toUpperCase() === 'PERSONALIZADO') {
    const de = paraDataMassa_(params.de);
    const ate = paraDataMassa_(params.ate);
    if (de && ate && de <= ate) return { inicio: de, fim: ate };
    return { inicio: dataInicioMassa_(DIAS_PADRAO_MASSA), fim: null };
  }
  return { inicio: dataInicioMassa_(lerDiasMassa_(params.dias)), fim: null };
}

// Lead sem data reconhecível fica de fora quando há trava (por segurança).
function dentroDoPeriodoMassa_(linha, periodo) {
  if (!periodo || (!periodo.inicio && !periodo.fim)) return true;
  const d = dataDoLeadEntrada_(linha);
  if (!d) return false;
  const dia = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (periodo.inicio && dia < periodo.inicio) return false;
  if (periodo.fim && dia > periodo.fim) return false;
  return true;
}

// ---------------------------------------------------------------------
// JÁ LIGADO no Código.gs entregue em 08/12 (refreshMatchEmMassa recebe o
// 4º argumento e filtra no laço e na contagem de "restantes"). As notas
// abaixo ficam só como referência.
// COMO LIGAR em refreshMatchEmMassa (2 linhas):
//
// 1) No começo da função, junto de onde lê plataforma/rangeAno:
//      const periodoMassa = lerPeriodoMassa_(e.parameter);
//    (use o mesmo objeto de onde a função já lê "plataforma" e "rangeAno")
//
// 2) Na condição que decide se a linha é elegível (onde testa
//    Erro_RPA / Codigo_Sem_Match e a plataforma), acrescentar:
//      && dentroDoPeriodoMassa_(linha, periodoMassa)
//    Tem que ser nessa mesma condição, que também conta os "restantes";
//    senão o laço do dashboard não termina.
//
// Depois: Salvar > Implantar > Gerenciar implantações > editar >
// Nova versão (não criar implantação nova, senão a URL muda).
// ---------------------------------------------------------------------
