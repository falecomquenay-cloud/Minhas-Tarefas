/*******************************************************************
 * CadastroSB — Sobressalentes
 * Backend Google Apps Script
 *
 * Recursos:
 *  - Login com usuário e senha (senha guardada apenas como hash)
 *  - Cada usuário edita somente os equipamentos sob sua responsabilidade
 *  - Perfil administrador: gerencia usuários e responsabilidades
 *  - Histórico completo de todas as ações
 *
 * PRIMEIRO USO: rode a função configurarSistema() uma vez.
 *******************************************************************/

var CONFIG = {
  // Deixe vazio para criar uma planilha nova automaticamente.
  // Depois de rodar configurarSistema(), cole aqui o ID que aparecer no log.
  PLANILHA_ID: '',
  TITULO: 'CadastroSB — Sobressalentes',
  HORAS_SESSAO: 12,
  ITERACOES_HASH: 500,
  ADMIN_INICIAL: { usuario: 'admin', senha: 'admin123', nome: 'Administrador' }
};

var ABAS = {
  USUARIOS:          { nome: 'Usuarios',          cab: ['id','usuario','nome','senha_hash','salt','papel','ativo','criado_em','ultimo_login'] },
  EQUIPAMENTOS:      { nome: 'Equipamentos',      cab: ['id','nome','ordem','criado_em','criado_por'] },
  PARTES:            { nome: 'Partes',            cab: ['id','equip_id','nome','ordem'] },
  COMPONENTES:       { nome: 'Componentes',       cab: ['id','equip_id','parte_id','nome','id_cad','especialidade','responsavel','status','obs','criado_em','criado_por','atualizado_em','atualizado_por','id_cad_em','status_em'] },
  RESPONSABILIDADES: { nome: 'Responsabilidades', cab: ['usuario_id','equip_id','definido_em','definido_por'] },
  HISTORICO:         { nome: 'Historico',         cab: ['data_hora','usuario','nome','acao','entidade','entidade_id','equipamento','descricao','valor_anterior','valor_novo'] }
};

var STATUS_VALIDOS = ['pendente','andamento','cadastro','concluido'];
var STATUS_LABEL = { pendente:'Pendente', andamento:'Em andamento', cadastro:'Em cadastro', concluido:'Concluído' };

/* =================================================================
 * 1. INSTALAÇÃO
 * ================================================================= */

/** Rode esta função UMA VEZ antes de publicar o app. */
function configurarSistema() {
  var ss = _planilha();
  Object.keys(ABAS).forEach(function (k) { _garantirAba(ABAS[k]); });

  var usuarios = _ler(ABAS.USUARIOS);
  if (!usuarios.length) {
    var salt = _novoSalt();
    _inserir(ABAS.USUARIOS, {
      id: _novoId('u'),
      usuario: CONFIG.ADMIN_INICIAL.usuario,
      nome: CONFIG.ADMIN_INICIAL.nome,
      senha_hash: _hash(CONFIG.ADMIN_INICIAL.senha, salt),
      salt: salt,
      papel: 'admin',
      ativo: 'sim',
      criado_em: _agora(),
      ultimo_login: ''
    });
  }

  var msg = '\n=============================================\n' +
            'Planilha de dados: ' + ss.getUrl() + '\n' +
            'ID da planilha: ' + ss.getId() + '\n' +
            'Usuário inicial: ' + CONFIG.ADMIN_INICIAL.usuario +
            '  |  Senha: ' + CONFIG.ADMIN_INICIAL.senha + '\n' +
            'TROQUE A SENHA NO PRIMEIRO ACESSO.\n' +
            '=============================================';
  Logger.log(msg);
  return msg;
}

/**
 * Preenche os carimbos de tempo dos componentes que já existiam antes
 * dessas colunas. Rode UMA VEZ depois de atualizar o código.
 *
 * O Histórico é a melhor fonte: dele saem a última mudança de status e a
 * primeira vez que o ID atual apareceu. Para o que o Histórico não cobre
 * (itens importados, ou anteriores ao registro), cai para a data de
 * atualização e, por fim, a de criação — nesses casos a data é aproximada.
 */
function migrarTempos() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    _garantirAba(ABAS.COMPONENTES);

    var comps = _ler(ABAS.COMPONENTES);
    var hist = _ler(ABAS.HISTORICO);

    /* Última mudança de status por componente. O histórico é gravado em
       ordem cronológica, então a última ocorrência vence. */
    var statusPor = {};
    hist.forEach(function (h) {
      if (h.acao === 'STATUS_ALTERADO' && h.entidade_id) statusPor[h.entidade_id] = h.data_hora;
    });

    /* Primeira vez em que o ID atual aparece no histórico daquele componente. */
    var idPor = {};
    comps.forEach(function (c) {
      var alvo = String(c.id_cad || '').trim();
      if (!alvo) return;
      for (var i = 0; i < hist.length; i++) {
        var h = hist[i];
        if (h.entidade_id !== c.id) continue;
        if (String(h.valor_novo || '').indexOf(alvo) >= 0) { idPor[c.id] = h.data_hora; break; }
      }
    });

    var n = 0, aprox = 0;
    comps.forEach(function (c) {
      var mudou = false;

      if (!String(c.status_em || '').trim()) {
        if (statusPor[c.id]) c.status_em = statusPor[c.id];
        else { c.status_em = c.atualizado_em || c.criado_em || _agora(); aprox++; }
        mudou = true;
      }

      if (!String(c.id_cad_em || '').trim() && String(c.id_cad || '').trim()) {
        if (idPor[c.id]) c.id_cad_em = idPor[c.id];
        else { c.id_cad_em = c.atualizado_em || c.criado_em || _agora(); aprox++; }
        mudou = true;
      }

      if (mudou) { _atualizar(ABAS.COMPONENTES, c._linha, c); n++; }
    });

    var msg = 'Tempos preenchidos em ' + n + ' componente(s). ' +
              aprox + ' data(s) vieram por aproximação (sem registro no histórico).';
    Logger.log(msg);
    return msg;
  } finally { try { lock.releaseLock(); } catch (x) {} }
}

/** Opcional: carrega os equipamentos de exemplo do protótipo original. */
function importarDadosExemplo() {
  if (_ler(ABAS.EQUIPAMENTOS).length) return 'Já existem equipamentos cadastrados. Nada foi importado.';

  var base = [
    ['Laminador de Tiras', [
      ['Acionamento', [['Motor principal','','Elétrica','Rafael Souza','andamento','']]],
      ['Cilindro de trabalho', [
        ['Mancal de encosto','','Mecânica','João Pereira','andamento','Verificar se o item já existe sob outro ID.'],
        ['Rolamento do mancal','NI-470110','Mecânica','Marina Lopes','concluido','']]],
      ['Sistema hidráulico', [
        ['Acumulador de pressão','','Mecânica','Ana Costa','pendente',''],
        ['Bomba hidráulica','NI-470255','Mecânica','Carlos Andrade','concluido',''],
        ['Válvula proporcional','SOL-8821','Elétrica','Rafael Souza','cadastro',''],
        ['Filtro de retorno','','Mecânica','João Pereira','pendente','']]]
    ]],
    ['Slitter', [
      ['Desbobinador', [
        ['Mandril','NI-470301','Mecânica','Carlos Andrade','concluido',''],
        ['Freio pneumático','','Mecânica','Marina Lopes','pendente','']]],
      ['Facas circulares', [
        ['Eixo de facas','NI-470318','Mecânica','João Pereira','concluido',''],
        ['Espaçador','SOL-8834','Mecânica','Ana Costa','cadastro',''],
        ['Porca de fixação','','Mecânica','Rafael Souza','pendente','']]],
      ['Painel elétrico', [
        ['Inversor de frequência','NI-470402','Elétrica','Rafael Souza','concluido',''],
        ['Contator principal','NI-470409','Elétrica','Carlos Andrade','concluido',''],
        ['Sensor de proximidade','','Elétrica','Marina Lopes','andamento','']]],
      ['Recolhedor', [['Redutor','','Mecânica','João Pereira','pendente','']]]
    ]],
    ['Ponte Rolante', [
      ['Translação', [
        ['Motor de translação','NI-470501','Elétrica','Carlos Andrade','concluido',''],
        ['Roda motriz','','Mecânica','Marina Lopes','pendente','']]],
      ['Içamento', [
        ['Cabo de aço','NI-470512','Mecânica','João Pereira','concluido',''],
        ['Gancho','SOL-8890','Mecânica','Ana Costa','cadastro','']]]
    ]]
  ];

  base.forEach(function (eq, ei) {
    var eid = _novoId('e');
    _inserir(ABAS.EQUIPAMENTOS, { id: eid, nome: eq[0], ordem: ei, criado_em: _agora(), criado_por: 'importacao' });
    eq[1].forEach(function (pt, pi) {
      var pid = _novoId('p');
      _inserir(ABAS.PARTES, { id: pid, equip_id: eid, nome: pt[0], ordem: pi });
      pt[1].forEach(function (c) {
        _inserir(ABAS.COMPONENTES, {
          id: _novoId('c'), equip_id: eid, parte_id: pid, nome: c[0], id_cad: c[1],
          especialidade: c[2], responsavel: c[3], status: c[4], obs: c[5],
          criado_em: _agora(), criado_por: 'importacao', atualizado_em: _agora(), atualizado_por: 'importacao'
        });
      });
    });
  });
  return 'Dados de exemplo importados.';
}

/* =================================================================
 * 2. WEB APP
 * ================================================================= */

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle(CONFIG.TITULO)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(arquivo) {
  return HtmlService.createHtmlOutputFromFile(arquivo).getContent();
}

/* =================================================================
 * 3. PLANILHA — HELPERS
 * ================================================================= */

function _planilha() {
  var props = PropertiesService.getScriptProperties();
  var id = CONFIG.PLANILHA_ID || props.getProperty('PLANILHA_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) { /* recria abaixo */ }
  }
  var ativa = SpreadsheetApp.getActiveSpreadsheet();
  if (ativa) { props.setProperty('PLANILHA_ID', ativa.getId()); return ativa; }
  var nova = SpreadsheetApp.create('CadastroSB — Dados');
  props.setProperty('PLANILHA_ID', nova.getId());
  return nova;
}

/* Conferido uma vez por execução: completar colunas a cada leitura seria caro. */
var _abasProntas = {};

function _garantirAba(def) {
  var ss = _planilha();
  var aba = ss.getSheetByName(def.nome);
  if (!aba) {
    aba = ss.insertSheet(def.nome);
    aba.getRange(1, 1, 1, def.cab.length).setValues([def.cab]).setFontWeight('bold').setBackground('#efeeeb');
    aba.setFrozenRows(1);
    _abasProntas[def.nome] = true;
  } else if (!_abasProntas[def.nome]) {
    _completarColunas(aba, def);
    _abasProntas[def.nome] = true;
  }
  var padrao = ss.getSheetByName('Página1') || ss.getSheetByName('Sheet1');
  if (padrao && ss.getSheets().length > 1 && padrao.getLastRow() === 0) ss.deleteSheet(padrao);
  return aba;
}

/**
 * Acrescenta ao FIM as colunas do cabeçalho que ainda não existem na aba.
 * As existentes não são tocadas nem reordenadas — a leitura é posicional,
 * então mexer na ordem quebraria os dados já gravados.
 */
function _completarColunas(aba, def) {
  var largura = aba.getLastColumn();
  var atuais = largura
    ? aba.getRange(1, 1, 1, largura).getValues()[0].map(function (c) { return String(c).trim(); })
    : [];
  while (atuais.length && atuais[atuais.length - 1] === '') atuais.pop();

  if (!atuais.length) {
    aba.getRange(1, 1, 1, def.cab.length).setValues([def.cab])
       .setFontWeight('bold').setBackground('#efeeeb');
    return;
  }

  var faltam = def.cab.filter(function (c) { return atuais.indexOf(c) < 0; });
  if (!faltam.length) return;

  var precisa = atuais.length + faltam.length;
  if (aba.getMaxColumns() < precisa) {
    aba.insertColumnsAfter(aba.getMaxColumns(), precisa - aba.getMaxColumns());
  }
  aba.getRange(1, atuais.length + 1, 1, faltam.length).setValues([faltam])
     .setFontWeight('bold').setBackground('#efeeeb');
}

function _ler(def) {
  var aba = _garantirAba(def);
  var ult = aba.getLastRow();
  if (ult < 2) return [];
  var valores = aba.getRange(2, 1, ult - 1, def.cab.length).getValues();
  return valores.map(function (linha, i) {
    var o = { _linha: i + 2 };
    def.cab.forEach(function (c, j) { o[c] = linha[j] === null ? '' : String(linha[j]); });
    return o;
  }).filter(function (o) { return o[def.cab[0]] !== ''; });
}

function _inserir(def, obj) {
  var aba = _garantirAba(def);
  aba.appendRow(def.cab.map(function (c) { return obj[c] === undefined ? '' : obj[c]; }));
  return obj;
}

function _atualizar(def, linha, obj) {
  var aba = _garantirAba(def);
  aba.getRange(linha, 1, 1, def.cab.length)
     .setValues([def.cab.map(function (c) { return obj[c] === undefined ? '' : obj[c]; })]);
}

function _excluirLinha(def, linha) {
  _garantirAba(def).deleteRow(linha);
}

function _excluirVarias(def, linhas) {
  var aba = _garantirAba(def);
  linhas.sort(function (a, b) { return b - a; }).forEach(function (l) { aba.deleteRow(l); });
}

function _novoId(prefixo) {
  return prefixo + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function _agora() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Sao_Paulo', 'yyyy-MM-dd HH:mm:ss');
}

/* =================================================================
 * 4. AUTENTICAÇÃO E SESSÃO
 * ================================================================= */

function _novoSalt() {
  return Utilities.base64Encode(Utilities.getUuid() + Math.random());
}

function _hash(senha, salt) {
  var v = salt + '|' + senha;
  for (var i = 0; i < CONFIG.ITERACOES_HASH; i++) {
    v = Utilities.base64Encode(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v, Utilities.Charset.UTF_8));
  }
  return v;
}

function _criarSessao(usuario) {
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  var exp = Date.now() + CONFIG.HORAS_SESSAO * 3600 * 1000;
  PropertiesService.getScriptProperties()
    .setProperty('SESS_' + token, JSON.stringify({ uid: usuario.id, exp: exp }));
  return token;
}

function _limparSessoesVencidas() {
  var props = PropertiesService.getScriptProperties();
  var todas = props.getProperties();
  Object.keys(todas).forEach(function (k) {
    if (k.indexOf('SESS_') !== 0) return;
    try {
      if (JSON.parse(todas[k]).exp < Date.now()) props.deleteProperty(k);
    } catch (e) { props.deleteProperty(k); }
  });
}

/** Devolve o usuário da sessão ou lança erro. */
function _sessao(token) {
  if (!token) throw new Error('SESSAO_INVALIDA');
  var bruto = PropertiesService.getScriptProperties().getProperty('SESS_' + token);
  if (!bruto) throw new Error('SESSAO_INVALIDA');
  var s = JSON.parse(bruto);
  if (s.exp < Date.now()) {
    PropertiesService.getScriptProperties().deleteProperty('SESS_' + token);
    throw new Error('SESSAO_INVALIDA');
  }
  var u = _ler(ABAS.USUARIOS).filter(function (x) { return x.id === s.uid; })[0];
  if (!u || u.ativo !== 'sim') throw new Error('SESSAO_INVALIDA');
  u.equips = _ler(ABAS.RESPONSABILIDADES)
    .filter(function (r) { return r.usuario_id === u.id; })
    .map(function (r) { return r.equip_id; });
  return u;
}

function _ehAdmin(u) { return u.papel === 'admin'; }

function _exigirAdmin(u) {
  if (!_ehAdmin(u)) {
    _log(u, 'ACESSO_NEGADO', 'permissao', u.id, '', 'Tentou executar uma ação restrita a administradores');
    throw new Error('Ação permitida somente para administradores.');
  }
}

function _podeEditar(u, equipId) {
  return _ehAdmin(u) || u.equips.indexOf(String(equipId)) >= 0;
}

function _exigirEdicao(u, equipId, nomeEquip) {
  if (!_podeEditar(u, equipId)) {
    _log(u, 'ACESSO_NEGADO', 'permissao', equipId, nomeEquip || '',
         'Tentou alterar um equipamento fora da sua responsabilidade');
    throw new Error('Você não é responsável pelo equipamento' + (nomeEquip ? ' "' + nomeEquip + '"' : '') + '.');
  }
}

/* =================================================================
 * 5. HISTÓRICO
 * ================================================================= */

function _log(u, acao, entidade, entId, equipNome, descricao, antes, depois) {
  try {
    _inserir(ABAS.HISTORICO, {
      data_hora: _agora(),
      usuario: u ? u.usuario : '-',
      nome: u ? u.nome : '-',
      acao: acao,
      entidade: entidade || '',
      entidade_id: entId || '',
      equipamento: equipNome || '',
      descricao: descricao || '',
      valor_anterior: antes === undefined || antes === null ? '' : String(antes),
      valor_novo: depois === undefined || depois === null ? '' : String(depois)
    });
  } catch (e) { /* histórico nunca derruba a operação */ }
}

/* =================================================================
 * 6. API — chamadas do navegador
 * ================================================================= */

function _ok(dados) { return JSON.parse(JSON.stringify(dados || {})); }

function _falha(e) {
  var m = (e && e.message) ? e.message : String(e);
  return { erro: m };
}

/** LOGIN */
function login(usuario, senha) {
  try {
    _limparSessoesVencidas();
    usuario = String(usuario || '').trim().toLowerCase();
    var u = _ler(ABAS.USUARIOS).filter(function (x) {
      return String(x.usuario).trim().toLowerCase() === usuario;
    })[0];

    if (!u || u.ativo !== 'sim' || _hash(String(senha || ''), u.salt) !== u.senha_hash) {
      _log({ usuario: usuario || '?', nome: '-' }, 'LOGIN_NEGADO', 'sessao', '', '', 'Tentativa de acesso sem sucesso');
      return { erro: 'Usuário ou senha incorretos.' };
    }

    u.ultimo_login = _agora();
    _atualizar(ABAS.USUARIOS, u._linha, u);
    var token = _criarSessao(u);
    _log(u, 'LOGIN', 'sessao', u.id, '', 'Entrou no sistema');

    return _ok({ token: token, usuario: _perfilPublico(u) });
  } catch (e) { return _falha(e); }
}

function logout(token) {
  try {
    var u = _sessao(token);
    _log(u, 'LOGOUT', 'sessao', u.id, '', 'Saiu do sistema');
  } catch (e) { /* silencioso */ }
  if (token) PropertiesService.getScriptProperties().deleteProperty('SESS_' + token);
  return { ok: true };
}

function _perfilPublico(u) {
  return { id: u.id, usuario: u.usuario, nome: u.nome, papel: u.papel, equips: u.equips || [] };
}

function trocarMinhaSenha(token, senhaAtual, senhaNova) {
  try {
    var u = _sessao(token);
    if (_hash(String(senhaAtual || ''), u.salt) !== u.senha_hash) return { erro: 'Senha atual incorreta.' };
    if (String(senhaNova || '').length < 6) return { erro: 'A nova senha precisa ter ao menos 6 caracteres.' };
    var salt = _novoSalt();
    u.salt = salt;
    u.senha_hash = _hash(senhaNova, salt);
    _atualizar(ABAS.USUARIOS, u._linha, u);
    _log(u, 'SENHA_ALTERADA', 'usuario', u.id, '', 'Alterou a própria senha');
    return _ok({ ok: true });
  } catch (e) { return _falha(e); }
}

/** ESTADO COMPLETO (equipamentos + permissões do usuário) */
function carregarEstado(token) {
  try {
    var u = _sessao(token);
    var equips = _ler(ABAS.EQUIPAMENTOS).sort(function (a, b) { return (+a.ordem || 0) - (+b.ordem || 0); });
    var partes = _ler(ABAS.PARTES).sort(function (a, b) { return (+a.ordem || 0) - (+b.ordem || 0); });
    var comps = _ler(ABAS.COMPONENTES);

    /* Equipamento sem ninguém responsável aparece no acompanhamento. */
    var comDono = {};
    _ler(ABAS.RESPONSABILIDADES).forEach(function (r) { comDono[r.equip_id] = true; });

    var porEquip = {};
    equips.forEach(function (e) {
      porEquip[e.id] = {
        id: e.id, nome: e.nome, podeEditar: _podeEditar(u, e.id),
        semDono: !comDono[e.id], partes: []
      };
    });
    var porParte = {};
    partes.forEach(function (p) {
      if (!porEquip[p.equip_id]) return;
      var obj = { id: p.id, nome: p.nome, componentes: [] };
      porParte[p.id] = obj;
      porEquip[p.equip_id].partes.push(obj);
    });
    comps.forEach(function (c) {
      var alvo = porParte[c.parte_id];
      if (!alvo) return;
      alvo.componentes.push({
        id: c.id, equipId: c.equip_id, parteId: c.parte_id, nome: c.nome, idCad: c.id_cad,
        esp: c.especialidade, resp: c.responsavel,
        status: STATUS_VALIDOS.indexOf(c.status) >= 0 ? c.status : 'pendente',
        obs: c.obs, atualizadoEm: c.atualizado_em, atualizadoPor: c.atualizado_por,
        criadoEm: c.criado_em, idCadEm: c.id_cad_em || '', statusEm: c.status_em || ''
      });
    });

    return _ok({
      usuario: _perfilPublico(u),
      equipamentos: equips.map(function (e) { return porEquip[e.id]; }),
      responsaveis: _ler(ABAS.USUARIOS)
        .filter(function (x) { return x.ativo === 'sim'; })
        .map(function (x) { return x.nome; })
        .sort()
    });
  } catch (e) { return _falha(e); }
}

/* ---------- Equipamentos (somente admin cria/exclui) ---------- */

function criarEquipamento(token, nome) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    _exigirAdmin(u);
    nome = String(nome || '').trim() || 'Novo equipamento';
    var id = _novoId('e');
    _inserir(ABAS.EQUIPAMENTOS, {
      id: id, nome: nome, ordem: _ler(ABAS.EQUIPAMENTOS).length, criado_em: _agora(), criado_por: u.usuario
    });
    _inserir(ABAS.PARTES, { id: _novoId('p'), equip_id: id, nome: 'Parte 1', ordem: 0 });
    _log(u, 'EQUIP_CRIADO', 'equipamento', id, nome, 'Criou o equipamento', '', nome);
    return _ok({ ok: true, id: id });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

function renomearEquipamento(token, id, nome) {
  try {
    var u = _sessao(token);
    var e = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === id; })[0];
    if (!e) return { erro: 'Equipamento não encontrado.' };
    _exigirEdicao(u, id, e.nome);
    var antes = e.nome;
    e.nome = String(nome || '').trim() || antes;
    _atualizar(ABAS.EQUIPAMENTOS, e._linha, e);
    _log(u, 'EQUIP_RENOMEADO', 'equipamento', id, e.nome, 'Renomeou o equipamento', antes, e.nome);
    return _ok({ ok: true });
  } catch (e) { return _falha(e); }
}

function excluirEquipamento(token, id) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    _exigirAdmin(u);
    var e = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === id; })[0];
    if (!e) return { erro: 'Equipamento não encontrado.' };
    var qtd = _ler(ABAS.COMPONENTES).filter(function (c) { return c.equip_id === id; }).length;

    _excluirVarias(ABAS.COMPONENTES, _ler(ABAS.COMPONENTES).filter(function (c) { return c.equip_id === id; }).map(function (c) { return c._linha; }));
    _excluirVarias(ABAS.PARTES, _ler(ABAS.PARTES).filter(function (p) { return p.equip_id === id; }).map(function (p) { return p._linha; }));
    _excluirVarias(ABAS.RESPONSABILIDADES, _ler(ABAS.RESPONSABILIDADES).filter(function (r) { return r.equip_id === id; }).map(function (r) { return r._linha; }));
    _excluirLinha(ABAS.EQUIPAMENTOS, e._linha);

    _log(u, 'EQUIP_EXCLUIDO', 'equipamento', id, e.nome, 'Excluiu o equipamento e ' + qtd + ' componente(s)', e.nome, '');
    return _ok({ ok: true });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

/* ---------- Partes ---------- */

function criarParte(token, equipId, nome) {
  try {
    var u = _sessao(token);
    var e = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === equipId; })[0];
    if (!e) return { erro: 'Equipamento não encontrado.' };
    _exigirEdicao(u, equipId, e.nome);
    var id = _novoId('p');
    nome = String(nome || '').trim() || 'Nova parte';
    _inserir(ABAS.PARTES, {
      id: id, equip_id: equipId, nome: nome,
      ordem: _ler(ABAS.PARTES).filter(function (p) { return p.equip_id === equipId; }).length
    });
    _log(u, 'PARTE_CRIADA', 'parte', id, e.nome, 'Criou a parte "' + nome + '"', '', nome);
    return _ok({ ok: true, id: id });
  } catch (e) { return _falha(e); }
}

function renomearParte(token, parteId, nome) {
  try {
    var u = _sessao(token);
    var p = _ler(ABAS.PARTES).filter(function (x) { return x.id === parteId; })[0];
    if (!p) return { erro: 'Parte não encontrada.' };
    var e = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === p.equip_id; })[0] || { nome: '' };
    _exigirEdicao(u, p.equip_id, e.nome);
    var antes = p.nome;
    p.nome = String(nome || '').trim() || antes;
    _atualizar(ABAS.PARTES, p._linha, p);
    _log(u, 'PARTE_RENOMEADA', 'parte', parteId, e.nome, 'Renomeou a parte', antes, p.nome);
    return _ok({ ok: true });
  } catch (e) { return _falha(e); }
}

function excluirParte(token, parteId) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    var p = _ler(ABAS.PARTES).filter(function (x) { return x.id === parteId; })[0];
    if (!p) return { erro: 'Parte não encontrada.' };
    var e = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === p.equip_id; })[0] || { nome: '' };
    _exigirEdicao(u, p.equip_id, e.nome);
    var comps = _ler(ABAS.COMPONENTES).filter(function (c) { return c.parte_id === parteId; });
    _excluirVarias(ABAS.COMPONENTES, comps.map(function (c) { return c._linha; }));
    _excluirLinha(ABAS.PARTES, p._linha);
    _log(u, 'PARTE_EXCLUIDA', 'parte', parteId, e.nome,
         'Excluiu a parte "' + p.nome + '" com ' + comps.length + ' componente(s)', p.nome, '');
    return _ok({ ok: true });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

/* ---------- Componentes ---------- */

function salvarComponente(token, dados) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    dados = dados || {};
    var parte = _ler(ABAS.PARTES).filter(function (x) { return x.id === dados.parteId; })[0];
    if (!parte) return { erro: 'Selecione uma parte válida.' };
    var equip = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === parte.equip_id; })[0] || { nome: '' };
    _exigirEdicao(u, parte.equip_id, equip.nome);

    var status = STATUS_VALIDOS.indexOf(dados.status) >= 0 ? dados.status : 'pendente';
    var idCad = String(dados.idCad || '').trim();
    if ((status === 'cadastro' || status === 'concluido') && !idCad) {
      return { erro: 'Informe o ID do cadastro para os status "Em cadastro" e "Concluído".' };
    }

    var registro = {
      nome: String(dados.nome || '').trim() || 'Novo componente',
      id_cad: idCad,
      especialidade: String(dados.esp || 'Mecânica'),
      responsavel: String(dados.resp || ''),
      status: status,
      obs: String(dados.obs || '')
    };

    if (dados.id) {
      var c = _ler(ABAS.COMPONENTES).filter(function (x) { return x.id === dados.id; })[0];
      if (!c) return { erro: 'Componente não encontrado.' };
      _exigirEdicao(u, c.equip_id, equip.nome);
      var antes = c.nome + ' | ' + (c.id_cad || 'sem ID') + ' | ' + STATUS_LABEL[c.status] +
                  ' | ' + c.especialidade + ' | ' + c.responsavel;
      var novo = registro.nome + ' | ' + (registro.id_cad || 'sem ID') + ' | ' + STATUS_LABEL[registro.status] +
                 ' | ' + registro.especialidade + ' | ' + registro.responsavel;

      /* Guardados antes da cópia, para saber o que de fato mudou. */
      var idAntes = String(c.id_cad || '').trim();
      var statusAntes = c.status;

      Object.keys(registro).forEach(function (k) { c[k] = registro[k]; });
      c.parte_id = parte.id;
      c.equip_id = parte.equip_id;
      c.atualizado_em = _agora();
      c.atualizado_por = u.usuario;

      /* O relógio do ID só reinicia quando ele sai do vazio; editar outro
         campo não deve rejuvenescer um ID antigo. */
      if (!idAntes && registro.id_cad) c.id_cad_em = _agora();
      else if (idAntes && !registro.id_cad) c.id_cad_em = '';
      if (statusAntes !== registro.status) c.status_em = _agora();
      _atualizar(ABAS.COMPONENTES, c._linha, c);
      _log(u, 'COMP_EDITADO', 'componente', c.id, equip.nome,
           'Editou "' + registro.nome + '" (parte: ' + parte.nome + ')', antes, novo);
      return _ok({ ok: true, id: c.id });
    }

    var id = _novoId('c');
    _inserir(ABAS.COMPONENTES, {
      id: id, equip_id: parte.equip_id, parte_id: parte.id,
      nome: registro.nome, id_cad: registro.id_cad, especialidade: registro.especialidade,
      responsavel: registro.responsavel, status: registro.status, obs: registro.obs,
      criado_em: _agora(), criado_por: u.usuario, atualizado_em: _agora(), atualizado_por: u.usuario,
      id_cad_em: registro.id_cad ? _agora() : '', status_em: _agora()
    });
    _log(u, 'COMP_CRIADO', 'componente', id, equip.nome,
         'Criou "' + registro.nome + '" na parte "' + parte.nome + '"', '',
         registro.nome + ' | ' + (registro.id_cad || 'sem ID') + ' | ' + STATUS_LABEL[registro.status]);
    return _ok({ ok: true, id: id });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

function alterarStatus(token, compId, novoStatus) {
  try {
    var u = _sessao(token);
    var c = _ler(ABAS.COMPONENTES).filter(function (x) { return x.id === compId; })[0];
    if (!c) return { erro: 'Componente não encontrado.' };
    var equip = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === c.equip_id; })[0] || { nome: '' };
    _exigirEdicao(u, c.equip_id, equip.nome);
    if (STATUS_VALIDOS.indexOf(novoStatus) < 0) return { erro: 'Status inválido.' };
    if ((novoStatus === 'cadastro' || novoStatus === 'concluido') && !String(c.id_cad || '').trim()) {
      return { erro: 'Informe o ID do cadastro antes de marcar como "' + STATUS_LABEL[novoStatus] + '".' };
    }
    var antes = c.status;
    c.status = novoStatus;
    if (antes !== novoStatus) c.status_em = _agora();
    c.atualizado_em = _agora();
    c.atualizado_por = u.usuario;
    _atualizar(ABAS.COMPONENTES, c._linha, c);
    _log(u, 'STATUS_ALTERADO', 'componente', c.id, equip.nome,
         'Alterou o status de "' + c.nome + '"', STATUS_LABEL[antes] || antes, STATUS_LABEL[novoStatus]);
    return _ok({ ok: true });
  } catch (e) { return _falha(e); }
}

function excluirComponente(token, compId) {
  try {
    var u = _sessao(token);
    var c = _ler(ABAS.COMPONENTES).filter(function (x) { return x.id === compId; })[0];
    if (!c) return { erro: 'Componente não encontrado.' };
    var equip = _ler(ABAS.EQUIPAMENTOS).filter(function (x) { return x.id === c.equip_id; })[0] || { nome: '' };
    _exigirEdicao(u, c.equip_id, equip.nome);
    _excluirLinha(ABAS.COMPONENTES, c._linha);
    _log(u, 'COMP_EXCLUIDO', 'componente', compId, equip.nome, 'Excluiu o componente "' + c.nome + '"',
         c.nome + ' | ' + (c.id_cad || 'sem ID') + ' | ' + (STATUS_LABEL[c.status] || c.status), '');
    return _ok({ ok: true });
  } catch (e) { return _falha(e); }
}

/* ---------- Administração de usuários ---------- */

function listarUsuarios(token) {
  try {
    var u = _sessao(token);
    _exigirAdmin(u);
    var resp = _ler(ABAS.RESPONSABILIDADES);
    var equips = _ler(ABAS.EQUIPAMENTOS);
    return _ok({
      usuarios: _ler(ABAS.USUARIOS).map(function (x) {
        return {
          id: x.id, usuario: x.usuario, nome: x.nome, papel: x.papel,
          ativo: x.ativo === 'sim', criadoEm: x.criado_em, ultimoLogin: x.ultimo_login,
          equips: resp.filter(function (r) { return r.usuario_id === x.id; }).map(function (r) { return r.equip_id; })
        };
      }),
      equipamentos: equips.map(function (e) { return { id: e.id, nome: e.nome }; })
    });
  } catch (e) { return _falha(e); }
}

function salvarUsuario(token, dados) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    _exigirAdmin(u);
    dados = dados || {};
    var apelido = String(dados.usuario || '').trim().toLowerCase();
    var nome = String(dados.nome || '').trim();
    var papel = dados.papel === 'admin' ? 'admin' : 'usuario';
    if (!apelido || !nome) return { erro: 'Preencha o nome e o usuário de acesso.' };

    var todos = _ler(ABAS.USUARIOS);
    var duplicado = todos.filter(function (x) {
      return String(x.usuario).toLowerCase() === apelido && x.id !== dados.id;
    })[0];
    if (duplicado) return { erro: 'Já existe um usuário com o login "' + apelido + '".' };

    if (dados.id) {
      var alvo = todos.filter(function (x) { return x.id === dados.id; })[0];
      if (!alvo) return { erro: 'Usuário não encontrado.' };
      var antes = alvo.usuario + ' | ' + alvo.nome + ' | ' + alvo.papel + ' | ' + (alvo.ativo === 'sim' ? 'ativo' : 'inativo');
      if (alvo.papel === 'admin' && papel !== 'admin') {
        var admins = todos.filter(function (x) { return x.papel === 'admin' && x.ativo === 'sim'; });
        if (admins.length <= 1) return { erro: 'É preciso manter ao menos um administrador ativo.' };
      }
      alvo.usuario = apelido;
      alvo.nome = nome;
      alvo.papel = papel;
      alvo.ativo = dados.ativo === false ? 'nao' : 'sim';
      if (dados.senha) {
        if (String(dados.senha).length < 6) return { erro: 'A senha precisa ter ao menos 6 caracteres.' };
        alvo.salt = _novoSalt();
        alvo.senha_hash = _hash(dados.senha, alvo.salt);
      }
      _atualizar(ABAS.USUARIOS, alvo._linha, alvo);
      _log(u, 'USUARIO_EDITADO', 'usuario', alvo.id, '', 'Editou o usuário "' + apelido + '"' +
           (dados.senha ? ' (senha redefinida)' : ''), antes,
           apelido + ' | ' + nome + ' | ' + papel + ' | ' + (alvo.ativo === 'sim' ? 'ativo' : 'inativo'));
      return _ok({ ok: true, id: alvo.id });
    }

    if (!dados.senha || String(dados.senha).length < 6) return { erro: 'Defina uma senha com ao menos 6 caracteres.' };
    var salt = _novoSalt();
    var id = _novoId('u');
    _inserir(ABAS.USUARIOS, {
      id: id, usuario: apelido, nome: nome, senha_hash: _hash(dados.senha, salt), salt: salt,
      papel: papel, ativo: 'sim', criado_em: _agora(), ultimo_login: ''
    });
    _log(u, 'USUARIO_CRIADO', 'usuario', id, '', 'Criou o usuário "' + apelido + '"', '', apelido + ' | ' + nome + ' | ' + papel);
    return _ok({ ok: true, id: id });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

function excluirUsuario(token, usuarioId) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    _exigirAdmin(u);
    if (usuarioId === u.id) return { erro: 'Você não pode excluir o próprio usuário.' };
    var todos = _ler(ABAS.USUARIOS);
    var alvo = todos.filter(function (x) { return x.id === usuarioId; })[0];
    if (!alvo) return { erro: 'Usuário não encontrado.' };
    if (alvo.papel === 'admin' && todos.filter(function (x) { return x.papel === 'admin' && x.ativo === 'sim'; }).length <= 1) {
      return { erro: 'É preciso manter ao menos um administrador ativo.' };
    }
    _excluirVarias(ABAS.RESPONSABILIDADES,
      _ler(ABAS.RESPONSABILIDADES).filter(function (r) { return r.usuario_id === usuarioId; }).map(function (r) { return r._linha; }));
    _excluirLinha(ABAS.USUARIOS, alvo._linha);
    _log(u, 'USUARIO_EXCLUIDO', 'usuario', usuarioId, '', 'Excluiu o usuário "' + alvo.usuario + '"', alvo.usuario + ' | ' + alvo.nome, '');
    return _ok({ ok: true });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

/** Define quais equipamentos o usuário pode editar. */
function definirResponsabilidades(token, usuarioId, equipIds) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var u = _sessao(token);
    _exigirAdmin(u);
    var alvo = _ler(ABAS.USUARIOS).filter(function (x) { return x.id === usuarioId; })[0];
    if (!alvo) return { erro: 'Usuário não encontrado.' };
    equipIds = (equipIds || []).map(String);

    var equips = _ler(ABAS.EQUIPAMENTOS);
    var nomePorId = {};
    equips.forEach(function (e) { nomePorId[e.id] = e.nome; });

    var atuais = _ler(ABAS.RESPONSABILIDADES).filter(function (r) { return r.usuario_id === usuarioId; });
    var antes = atuais.map(function (r) { return nomePorId[r.equip_id] || r.equip_id; }).sort().join(', ') || '(nenhum)';

    _excluirVarias(ABAS.RESPONSABILIDADES, atuais.map(function (r) { return r._linha; }));
    equipIds.forEach(function (eid) {
      if (!nomePorId[eid]) return;
      _inserir(ABAS.RESPONSABILIDADES, {
        usuario_id: usuarioId, equip_id: eid, definido_em: _agora(), definido_por: u.usuario
      });
    });

    var depois = equipIds.map(function (id) { return nomePorId[id]; }).filter(Boolean).sort().join(', ') || '(nenhum)';
    _log(u, 'RESPONSABILIDADE_DEFINIDA', 'usuario', usuarioId, '',
         'Definiu os equipamentos de "' + alvo.usuario + '"', antes, depois);
    return _ok({ ok: true });
  } catch (e) { return _falha(e); } finally { try { lock.releaseLock(); } catch (x) {} }
}

/* ---------- Histórico ---------- */

function listarHistorico(token, filtros) {
  try {
    var u = _sessao(token);
    filtros = filtros || {};
    var limite = Math.min(+filtros.limite || 300, 2000);
    var busca = String(filtros.busca || '').toLowerCase();
    var equip = String(filtros.equipamento || '');
    var quem = String(filtros.usuario || '');

    var equipsPermitidos = {};
    if (!_ehAdmin(u)) {
      _ler(ABAS.EQUIPAMENTOS).forEach(function (e) {
        if (u.equips.indexOf(e.id) >= 0) equipsPermitidos[e.nome] = true;
      });
    }

    var linhas = _ler(ABAS.HISTORICO).filter(function (h) {
      if (equip && h.equipamento !== equip) return false;
      if (quem && h.usuario !== quem) return false;
      if (busca) {
        var alvo = (h.usuario + ' ' + h.nome + ' ' + h.acao + ' ' + h.equipamento + ' ' +
                    h.descricao + ' ' + h.valor_anterior + ' ' + h.valor_novo).toLowerCase();
        if (alvo.indexOf(busca) < 0) return false;
      }
      // usuário comum vê o histórico dos equipamentos sob sua responsabilidade e as próprias ações
      if (!_ehAdmin(u)) {
        if (h.usuario === u.usuario) return true;
        return !!(h.equipamento && equipsPermitidos[h.equipamento]);
      }
      return true;
    });

    linhas.reverse();
    return _ok({
      total: linhas.length,
      registros: linhas.slice(0, limite).map(function (h) {
        return {
          dataHora: h.data_hora, usuario: h.usuario, nome: h.nome, acao: h.acao,
          entidade: h.entidade, equipamento: h.equipamento, descricao: h.descricao,
          antes: h.valor_anterior, depois: h.valor_novo
        };
      })
    });
  } catch (e) { return _falha(e); }
}
