'use strict';

// ════════════════════════════════════════════════════════════════════════
// GUARD — conector do Claude (MCP remoto do Engine; v1 17/11, v2 17/12/2026)
// ════════════════════════════════════════════════════════════════════════
// O Claude lê o CRM pelo /api/mcp com o token OAuth do PRÓPRIO usuário
// (servidor OAuth 2.1 do Supabase Auth, consentimento em /oauth/consent).
// Invariantes:
//   1. Leituras são SÓ leitura (token OAuth + RLS) e abrem a tela do Engine.
//   1b. Ações (aprovar, reprovar, mover, tarefa, enviar) são SÓ-DA-TELA
//      (o modelo não as vê), exigem token da tela + cliente claude.ai/.com +
//      registro idempotente em mcp_acoes, e rodam a server action de sempre.
//   1c. Pelo chat o Claude só PREPARA (preparar_*): quadro de confirmação,
//      leitura pura; a ação sai só do clique, pelas ferramentas da tela.
//      Quadro: 1 clique, validade de 30 min (fechada), chave estável.
//   2. Auth: Bearer obrigatório, token de OAuth (client_id), papel CEO/CTO
//      ativo, 401 com resource_metadata (o Claude segue esse link).
//   3. Consentimento: aprovar exige CEO/CTO E destino oficial do Claude (com
//      registro dinâmico, qualquer app pode pedir — phishing).
//   4. Middleware: /api/mcp e /.well-known públicos (a rota se protege);
//      /oauth/ volta ao consentimento depois do login; os 2 middlewares iguais.
//   5. Login só aceita `next` para o consentimento (sem open redirect).
//   6. Banco: token do conector segue SOMENTE LEITURA (policy por client_id).
//   7. Sessão delegada: escopo contido, inerte fora do conector.
//   8. Tela: HTML autocontido, sem rede.
//   9. Automações e chatbot FORA do conector (nem leitura); Fluxos só
//      visualização — decisão do CEO 19/12/2026.
//  10. O conector só age quando CHAMADO (/easy-… ou pelo nome): a regra abre
//      as instruções e a descrição de cada ferramenta que o Claude vê —
//      ligado, ele puxava o Easy Control em toda pergunta (30/12/2026).
// O comportamento é EXECUTADO no Vitest (src/lib/mcp/*.test.ts).
// ════════════════════════════════════════════════════════════════════════

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const crm = (...p) => fs.readFileSync(path.join(__dirname, '..', 'apps', 'crm', ...p), 'utf8');
const ferramentas = crm('src', 'lib', 'mcp', 'ferramentas.ts');
const auth = crm('src', 'lib', 'mcp', 'auth.ts');
const rota = crm('src', 'app', 'api', 'mcp', 'route.ts');
const acao = crm('src', 'lib', 'actions', 'oauth-consentimento.ts');
const consent = crm('src', 'app', '(auth)', 'oauth', 'consent', 'page.tsx');
const mcp = (arquivo) => crm('src', 'lib', 'mcp', arquivo);
const LEITURAS = ['ferramentas.ts', 'leituras-operacao.ts', 'leituras-gestao.ts', 'leituras-caixas.ts', 'preparos.ts'];
const acoes = mcp('acoes.ts');

/** Trechos entre um `registerAppTool(` e o próximo (um por ferramenta). */
const blocosFerramenta = (src) => src.split('registerAppTool(').slice(1);
/** Corpo de uma função top-level (até a próxima declaração no nível zero). */
const corpoFuncao = (src, assinatura) => {
  const i = src.indexOf(assinatura);
  assert.ok(i >= 0, `${assinatura} sumiu`);
  const fim = src.slice(i + 1).search(/\n(async )?function |\nexport /);
  return fim < 0 ? src.slice(i) : src.slice(i, i + 1 + fim);
};

/** Todos os .ts/.tsx de apps/crm/src (para conferir quem usa o quê). */
function fontesCrm(dir = path.join(__dirname, '..', 'apps', 'crm', 'src'), saida = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fontesCrm(p, saida);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) saida.push(p);
  }
  return saida;
}

test('1: leituras do conector são SÓ leitura e abrem a tela do Engine', () => {
  const lidos = [...LEITURAS, 'comum.ts', 'tela.ts', 'auth.ts'].map((f) => [f, mcp(f)]).concat([['route.ts', rota]]);
  for (const [nome, bruto] of lidos) {
    const src = bruto.replace(/createHash\("sha256"\)\.update\(/g, ''); // hash, não banco
    assert.ok(!/\.(insert|update|upsert|delete)\(/.test(src), `${nome}: escrita no banco pelo conector`);
    assert.ok(!/\.rpc\(/.test(src), `${nome}: RPC pode escrever — leitura não chama RPC`);
    assert.ok(!/supabase-admin|SUPABASE_SERVICE_KEY|createAdminClient/.test(src), `${nome}: service role ignora RLS`);
    assert.ok(!/server\.registerTool\(/.test(src), `${nome}: ferramenta fora do registerAppTool (sem tela e sem revisão deste guard)`);
  }
  assert.match(mcp('comum.ts'), /export const ANOTACAO_LEITURA = \{ readOnlyHint: true, openWorldHint: false \} as const;/);
  let total = 0;
  for (const f of LEITURAS) {
    for (const bloco of blocosFerramenta(mcp(f))) {
      total += 1;
      const nome = (bloco.match(/^\s*server,\s*"(\w+)"/) ?? [])[1] ?? `${f}#${total}`;
      assert.match(bloco, /annotations: (ANOTACAO_LEITURA|\{ readOnlyHint: true, openWorldHint: true \}),/, `${nome}: leitura sem readOnlyHint`);
      assert.match(bloco, /_meta: META_TELA,/, `${nome}: leitura sem a tela (ou marcada só-da-tela)`);
    }
  }
  assert.equal(total, 21, 'ferramenta de leitura nova? revise este guard e o texto do consentimento');
});

test('1b: ações só pela tela, com clique humano, token, cliente claude.ai e idempotência', () => {
  const tela = mcp('tela.ts');
  assert.match(tela, /export const META_SO_TELA = \{ ui: \{ resourceUri: URI_TELA, visibility: \["app"( as const)?\] \} \};/, 'ação visível ao modelo');
  const blocos = blocosFerramenta(acoes);
  assert.equal(blocos.length, 6, 'ação nova? revise este guard e o texto do consentimento');
  for (const bloco of blocos) {
    const nome = (bloco.match(/^\s*server,\s*"(\w+)"/) ?? [])[1];
    assert.match(bloco, /_meta: META_SO_TELA,/, `${nome}: ação listada para o modelo`);
    if (nome !== 'abrir_sessao_tela') assert.match(bloco, /executarAcao\(/, `${nome}: ação sem token/cliente/idempotência`);
  }
  // Ordem das travas: o token da tela vem antes do núcleo (executarRegistrada),
  // e nenhuma ferramenta da tela chama o núcleo direto (pularia o token).
  const emOrdem = (nome, src, ordem) => {
    const pos = ordem.map((p) => src.indexOf(p));
    pos.forEach((v, i) => assert.ok(v >= 0, `${nome}: ${ordem[i]} sumiu`));
    for (let i = 1; i < pos.length; i += 1) assert.ok(pos[i] > pos[i - 1], `${nome}: ${ordem[i]} antes de ${ordem[i - 1]}`);
  };
  emOrdem('executarAcao', corpoFuncao(acoes, 'async function executarAcao('), ['validarTokenTela(', 'if (!token.ok) return falha(', 'return executarRegistrada(ctx, pedido, REGRAS_TELA, fn);']);
  for (const bloco of blocos) assert.ok(!/executarRegistrada\(\s*ctx/.test(bloco.split('\nfunction ')[0].split('\nexport ')[0]), 'ferramenta da tela pulando o token do quadro');
  const exec = corpoFuncao(acoes, 'export async function executarRegistrada(');
  emOrdem('executarRegistrada', exec, ['hasServiceKey()', 'clientePodeAgir(admin, ctx.clientId)', 'acoesLigadas(admin, regras.toggle)', 'jaRegistrada(', 'verificarLimites(', '.insert(', 'rodarAcao(']);
  assert.equal((acoes.match(/executarComoUsuario\(/g) ?? []).length, 1);
  assert.match(corpoFuncao(acoes, 'async function rodarAcao('), /return await executarComoUsuario\(ctx\.usuarioId, fn\);/);
  assert.equal((acoes.match(/await rodarAcao\(/g) ?? []).length, 1, 'ação executada fora das travas');
  assert.match(acoes, /const REGRAS_TELA: RegrasExecucao = \{\s*toggle: TOGGLE_ACOES,/);
  // Só o conector de envio (envio.ts) usa o núcleo sem o token da tela.
  for (const arquivo of fontesCrm()) {
    if (fs.readFileSync(arquivo, 'utf8').includes('executarRegistrada')) {
      assert.ok(['acoes.ts', 'envio.ts'].includes(path.basename(arquivo)), `${arquivo} executa ação sem o token da tela`);
    }
  }
  assert.match(exec, /if \(registro\.error\?\.code === "23505"\) return respostaRepetida\(/, 'duplo clique executaria duas vezes');
  // A única tabela que o conector escreve direto é a trilha mcp_acoes; fora
  // dela, só LÊ a chave de liga/desliga (fail-closed: erro = desligada).
  for (const m of acoes.matchAll(/\.from\("(\w+)"\)/g)) {
    assert.ok(['mcp_acoes', 'configuracoes_sistema'].includes(m[1]), `acoes.ts escreve/lê ${m[1]} direto (use a server action)`);
  }
  const chave = corpoFuncao(acoes, 'async function acoesLigadas(');
  assert.equal((acoes.match(/\.from\("configuracoes_sistema"\)/g) ?? []).length, 1);
  assert.ok(chave.includes('.from("configuracoes_sistema")') && !/\.(insert|update|upsert|delete)\(/.test(chave), 'chave das ações lida fora de acoesLigadas ou escrita');
  assert.match(chave, /if \(error\) \{[\s\S]*?return false;/, 'erro ao ler a chave tem de DESLIGAR as ações');
  assert.match(chave, /return valor\[toggle\] !== false;/);
  assert.match(acoes, /const TOGGLE_ACOES = "conector_claude_acoes";/);
  assert.match(acoes, /return clienteDesenhaTelas\(data\.redirect_uris\);/);
  const sessao = blocos.find((b) => /^\s*server,\s*"abrir_sessao_tela"/.test(b)) ?? '';
  assert.ok(sessao.indexOf('clientePodeAgir(') > 0 && sessao.indexOf('clientePodeAgir(') < sessao.indexOf('emitirTokenTela('), 'token entregue a cliente que não desenha telas');
  assert.ok(sessao.indexOf('acoesLigadas(admin, TOGGLE_ACOES)') > 0 && sessao.indexOf('acoesLigadas(admin, TOGGLE_ACOES)') < sessao.indexOf('emitirTokenTela('), 'token entregue com as ações desligadas');
  // Token SÓ no _meta: nunca no texto (o que um modelo leria).
  assert.match(sessao, /_meta: \{ \[META_TOKEN_TELA\]: token \}/, 'token da tela fora do _meta');
  const textoSessao = sessao.slice(sessao.indexOf('...ok({'), sessao.indexOf('_meta: { [META_TOKEN_TELA]'));
  assert.ok(textoSessao.length > 0 && !/\btoken\b/.test(textoSessao), 'token da tela no texto do resultado (o que um modelo leria)');
  const allow = mcp('redirect-consentimento.ts');
  assert.match(allow, /return redirectUris\.every\(/, 'basta UM redirect de loopback para o cliente expor ações ao modelo');
  assert.match(allow, /u\.protocol === "https:" && !u\.search && !u\.hash && DESTINOS_HTTPS\.has/);
  const token = mcp('token-tela.ts');
  assert.match(token, /export const VALIDADE_TOKEN_TELA_MS = 30 \* 60_000;/);
  assert.match(token, /timingSafeEqual\(esperada, recebida\)/);
  assert.match(token, /if \(carga\.u !== usuarioId \|\| carga\.c !== clientId\) return/, 'token de outra pessoa/conexão aceito');
});

test('1c: pelo chat o Claude só PREPARA — o quadro não executa sem o clique', () => {
  const prep = mcp('preparos.ts');
  for (const proibido of ['@/lib/actions/', 'supabase-admin', 'sessao-delegada', 'token-tela', 'executarAcao', 'from "./acoes"']) {
    assert.ok(!prep.includes(proibido), `preparos.ts não pode usar ${proibido} (preparar ≠ executar)`);
  }
  const blocos = blocosFerramenta(prep);
  assert.equal(blocos.length, 3, 'preparo novo? revise este guard e o texto do consentimento');
  for (const bloco of blocos) {
    const nome = (bloco.match(/^\s*server,\s*"(\w+)"/) ?? [])[1];
    assert.match(bloco, /\$\{NAO_EXECUTA\}/, `${nome}: descrição não avisa o modelo de que nada acontece sem o clique`);
    assert.match(bloco, /confirmado: false,/, `${nome}: resultado sem confirmado:false`);
  }
  assert.match(ferramentas, /Você não executa ações: você as PREPARA\./, 'instruções do servidor perderam a regra do preparo');
  // A tela só chama ação pelo executarAcao (token da sessão + chave de idempotência do clique).
  const tela = crm('mcp-tela', 'tela.ts');
  assert.ok(!/chamar\("acao_/.test(tela), 'tela chama ação sem passar por executarAcao');
  assert.ok(!/callServerTool\(\{ name: "acao_/.test(tela), 'tela chama ação direto na ponte');
  // Quadro velho (conversa reaberta) não reexibe um Confirmar vivo — e falha FECHADA sem data.
  assert.match(tela, /const VALIDADE_QUADRO_MS = 30 \* 60_000;/);
  const quadro = corpoFuncao(tela, 'function quadroPreparado(');
  assert.match(quadro, /if \(quadroExpirado\(d\)\)/, 'quadro preparado sem validade');
  assert.match(corpoFuncao(tela, 'function quadroExpirado('), /return !Number\.isFinite\(em\) \|\|/, 'quadro sem preparado_em conta como válido');
  assert.match(quadro, /validar: \(\) => \(quadroExpirado\(d\) \?/, 'validade não é conferida no clique');
  // 1 clique SÓ no quadro (o compositor passa por ele): nenhuma tela de consulta perde o "tem certeza?".
  assert.equal((tela.match(/umClique: true/g) ?? []).length, 1, 'umClique fora do quadroPreparado');
  assert.match(quadro, /umClique: true,/);
  assert.match(corpoFuncao(tela, 'function telaCompositor('), /return quadroPreparado\(v, d, \{/, 'compositor fora do quadro (sem validade/chave)');
  // Chave do quadro vem do servidor e sobrevive a conversa reaberta: o mesmo quadro não executa 2x.
  assert.match(quadro, /chave: \(\) => chaveDoQuadro\(d, v\),/);
  assert.match(quadro, /if \(!r\.mesmaChave\) v\.tentativa/, 'falha de rede trocaria a chave (2ª execução possível)');
  assert.match(tela, /const EM_ANDAMENTO = \/ainda está em andamento\/i;/);
  assert.match(acoes, /Esta ação ainda está em andamento\./, 'texto do servidor mudou: a tela trocaria a chave no meio da execução');
  for (const arquivo of ['preparos.ts', 'leituras-operacao.ts']) {
    assert.match(mcp(arquivo), /chave_quadro: novaChaveQuadro\(\),/, `${arquivo}: quadro sem chave própria`);
  }
  // Redesenho reaproveita o DOM do quadro: nada de 2º Confirmar vivo durante a execução.
  assert.match(corpoFuncao(tela, 'function corpoDa('), /const vivo = quadrosVivos\.get\(visao\);/);
});

test('2: auth exige Bearer OAuth (client_id), emissor do projeto e papel CEO/CTO ativo', () => {
  assert.match(auth, /const \{ data, error \} = await supabase\.auth\.getClaims\(token\);/, 'assinatura/expiração validadas pelo JWKS');
  assert.match(auth, /claims\.iss === emissorOAuth\(\)/);
  assert.match(auth, /audienciaInclui\(claims\.aud, "authenticated"\)/);
  assert.match(auth, /typeof clientId === "string" &&\s*\n\s*clientId\.length > 0/, 'token de sessão do navegador viraria credencial');
  assert.match(auth, /const PAPEIS_PERMITIDOS = new Set\(\["ceo", "cto"\]\);/);
  assert.match(auth, /perfil\.data\.ativo === false/, 'usuário desativado continuaria lendo o CRM');
  assert.match(auth, /global: \{ headers: \{ Authorization: `Bearer \$\{token\}` \} \}/, 'consultas têm de rodar com o token do usuário (RLS)');
  assert.match(auth, /`Bearer resource_metadata="\$\{urlMetadadosRecurso\(origem, caminho\)\}"`/, 'sem o desafio o Claude não descobre o OAuth');
  // Sem caminho = conector principal; só o de envio passa o dele.
  assert.match(auth, /urlMetadadosRecurso = \(origem: string, caminho: CaminhoConector = CAMINHO_MCP\)/);
  assert.match(auth, /if \(cabecalho\?\.alg !== ALG_ESPERADO \|\| typeof cabecalho\.kid !== "string"/, 'token forjado forçaria ida à rede a cada request');
  assert.match(auth, /if \(error && ehFalhaTransitoria\(error\)\) return \{ ok: false, resposta: respostaIndisponivel\(\) \};/, 'pane do Supabase viraria "refaça o login"');
  // Stateless e só POST.
  assert.match(rota, /sessionIdGenerator: undefined,/);
  assert.match(rota, /const auth = await autenticarMcp\(req, origem\);\s*\n\s*if \(!auth\.ok\) return auth\.resposta;/);
  assert.ok(rota.indexOf('autenticarMcp(') < rota.indexOf('criarServidorMcp('), 'servidor montado antes de autenticar');
  // Metadados RFC 9728 nos dois caminhos que o Claude tenta.
  for (const p of [['route.ts'], ['api', 'mcp', 'route.ts']]) {
    const src = crm('src', 'app', '.well-known', 'oauth-protected-resource', ...p);
    assert.match(src, /metadadosRecursoProtegido\(new URL\(req\.url\)\.origin\)/);
  }
});

test('3: aprovar exige CEO/CTO ATIVO e destino oficial do Claude — na action E na tela', () => {
  const aprovar = acao.slice(acao.indexOf('if (decisao === "aprovar") {'));
  assert.ok(aprovar.length > 0, 'ramo de aprovação sumiu');
  const iPapel = aprovar.indexOf('if (perfil.ativo === false || !isCeoLevel(perfil.papel)) voltarComErro(id, "papel");');
  const iDestino = aprovar.indexOf('if (!destinoOficial) voltarComErro(id, "destino");');
  const iAprova = aprovar.indexOf('approveAuthorization(');
  assert.ok(iPapel > 0 && iDestino > 0 && iAprova > iPapel && iAprova > iDestino, 'papel/ativo e destino conferidos ANTES de aprovar');
  assert.match(acao, /const destinoOficial = redirectPermitidoParaConsentimento\(pedido\.redirect_uri\);/);
  assert.match(aprovar, /!redirectPermitidoParaConsentimento\(r\.data\.redirect_url, \{ comParametros: true \}\)/, 'o redirect final também é conferido');
  assert.ok(!/try \{[^}]*redirect\(/.test(acao), 'redirect() dentro de try engole o NEXT_REDIRECT');
  assert.match(consent, /const nivelCeo = perfil\.ativo !== false && isCeoLevel\(perfil\.papel\);/);
  assert.match(consent, /const podeAprovar = nivelCeo && destinoOficial;/);
  // Já autorizado: pede clique (link aberto por engano não completa a conexão).
  const jaAutorizado = consent.slice(consent.indexOf('if (!("authorization_id" in detalhes.data)) {'), consent.indexOf('const pedido = detalhes.data;'));
  assert.ok(!/redirect\(/.test(jaAutorizado), 'conexão já autorizada voltou a redirecionar sem clique');
  assert.match(jaAutorizado, /<a href=\{destino\}/);
  assert.match(crm('src', 'components', 'auth', 'BotoesConsentimento.tsx'), /disabled=\{pending\}/, 'duplo clique aprovaria duas vezes');
  const allow = crm('src', 'lib', 'mcp', 'redirect-consentimento.ts');
  assert.match(allow, /"https:\/\/claude\.ai\/api\/mcp\/auth_callback"/);
  assert.match(allow, /return DESTINOS_HTTPS\.has\(`\$\{u\.origin\}\$\{u\.pathname\}`\);/, 'comparar por prefixo deixaria claude.ai.evil.com passar');
  assert.match(allow, /u\.pathname === CAMINHO_LOOPBACK/, 'loopback em qualquer caminho vaza o código por open redirect local');
});

test('4: middleware — conector público (se protege sozinho) e consentimento volta após login', () => {
  const raiz = crm('middleware.ts');
  const src = crm('src', 'middleware.ts');
  assert.equal(raiz, src, 'os dois middlewares do Engine divergiram (qual vale depende do build)');
  assert.match(src, /const PUBLIC_ROUTES_EXATAS = \["\/api\/mcp", "\/api\/mcp-envio"\];/, 'conectores têm de ser caminhos EXATOS (rota nova não fica pública sem querer)');
  assert.match(src, /PUBLIC_ROUTES_EXATAS\.includes\(pathname\)/);
  assert.ok(src.includes('"/.well-known/",'), 'descoberta OAuth caindo no /login quebra o Claude');
  assert.ok(!/PUBLIC_ROUTES = \[[^\]]*"\/oauth/.test(src), 'consentimento NÃO pode ser público');
  assert.match(src, /const VOLTA_APOS_LOGIN = \["\/oauth\/"\];/);
  assert.match(src, /loginUrl\.searchParams\.set\("next", `\$\{pathname\}\$\{request\.nextUrl\.search\}`\);/);
  assert.match(src, /response\.headers\.set\("Content-Security-Policy", "frame-ancestors 'none'"\);/, 'consentimento em iframe = clickjacking');
});

test('5: login só honra `next` do consentimento (sem open redirect)', () => {
  const login = crm('src', 'app', '(auth)', 'login', 'page.tsx');
  assert.match(login, /const PREFIXOS_NEXT_PERMITIDOS = \["\/oauth\/consent"\];/);
  assert.match(login, /!next\.startsWith\("\/"\) \|\| next\.startsWith\("\/\/"\)/, '//evil.com sairia do domínio');
  assert.match(login, /router\.push\(destinoAposLogin\(\)\);/);
});

test('6: token do conector é SOMENTE LEITURA no banco (policy restritiva por client_id)', () => {
  const migDir = path.join(__dirname, '..', 'supabase', 'migrations');
  const arquivos = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  const base = arquivos.find((f) => f.endsWith('_conector_claude_somente_leitura.sql'));
  assert.ok(base, 'migration da trava de escrita do conector sumiu');
  const sql = fs.readFileSync(path.join(migDir, base), 'utf8');
  assert.match(sql, /condicao constant text := '\(\(auth\.jwt\(\) ->> ''client_id''\) IS NULL\)';/);
  for (const cmd of ['INSERT TO authenticated WITH CHECK %s', 'UPDATE TO authenticated USING %s WITH CHECK %s', 'DELETE TO authenticated USING %s']) {
    assert.ok(sql.includes(`AS RESTRICTIVE FOR ${cmd}`), `policy restritiva de ${cmd.split(' ')[0]} sumiu`);
  }
  assert.match(sql, /SELECT public\.conector_somente_leitura_aplicar\('public'\);/);
  // Tabela NOVA depois desta migration tem de receber a trava também: a função
  // (todas as tabelas) OU as 3 policies restritivas explícitas na tabela nova.
  const cond = "\\(\\(auth\\.jwt\\(\\) ->> 'client_id'\\) IS NULL\\)";
  for (const f of arquivos.filter((a) => a > base)) {
    // Sem comentários: citar a função num comentário não aplica trava nenhuma.
    const conteudo = fs.readFileSync(path.join(migDir, f), 'utf8').replace(/--.*$/gm, '');
    if (!/ENABLE ROW LEVEL SECURITY/i.test(conteudo)) continue;
    if (/conector_somente_leitura_aplicar\(/.test(conteudo)) continue;
    const tabelas = [...conteudo.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)/gi)].map((m) => m[1]);
    for (const t of tabelas) {
      for (const [op, corpo] of [['ins', `FOR INSERT TO authenticated\\s+WITH CHECK ${cond}`], ['upd', `FOR UPDATE TO authenticated\\s+USING ${cond} WITH CHECK ${cond}`], ['del', `FOR DELETE TO authenticated\\s+USING ${cond}`]]) {
        const re = new RegExp(`CREATE POLICY conector_somente_leitura_${op} ON public\\.${t} AS RESTRICTIVE ${corpo}`);
        assert.match(conteudo, re, `${f}: ${t} sem a trava de escrita do conector do Claude (${op})`);
      }
    }
  }
});

test('6b: trilha das ações (mcp_acoes) com idempotência e sem escrita pelo PostgREST', () => {
  const migDir = path.join(__dirname, '..', 'supabase', 'migrations');
  const f = fs.readdirSync(migDir).find((a) => a.endsWith('_mcp_acoes_conector_claude.sql'));
  assert.ok(f, 'migration da mcp_acoes sumiu');
  const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
  assert.match(sql, /CONSTRAINT uq_mcp_acoes_idempotencia UNIQUE \(usuario_id, idempotencia\)/);
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.mcp_acoes FROM anon, authenticated;/);
});

test('7: sessão delegada — escopo contido e inerte fora do conector', () => {
  const server = crm('src', 'lib', 'supabase-server.ts');
  assert.match(server, /const delegado = clienteDelegadoAtivo\(\);\s*\n\s*if \(delegado\) return delegado as unknown as/);
  assert.match(server, /return criarClientePorCookies\(await cookies\(\)\);/, 'caminho dos cookies das telas mudou');
  // Qualquer menção (import, chamada, re-export) fora destes arquivos = escopo vazando.
  const permitidos = {
    rodarComClienteDelegado: ['supabase-delegado.ts', 'sessao-delegada.ts', 'leituras-gestao.ts'],
    clienteDelegadoAtivo: ['supabase-delegado.ts', 'supabase-server.ts'],
    executarComoUsuario: ['sessao-delegada.ts', 'acoes.ts'],
  };
  for (const arquivo of fontesCrm()) {
    const src = fs.readFileSync(arquivo, 'utf8');
    for (const [nome, quem] of Object.entries(permitidos)) {
      if (src.includes(nome)) assert.ok(quem.includes(path.basename(arquivo)), `${path.relative(process.cwd(), arquivo)} usa ${nome}`);
    }
  }
  const sessao = mcp('sessao-delegada.ts');
  assert.match(sessao, /link\.data\.user\?\.id !== usuarioId/, 'link mágico de outra conta viraria sessão');
  assert.match(sessao, /verificado\.data\.user\?\.id !== usuarioId/);
  assert.match(sessao, /persistSession: false/);
  assert.match(sessao, /\} finally \{[\s\S]*admin\.auth\.admin\.signOut\(accessToken, "local"\)/, 'sessão da ação ficaria viva');
});

test('8: tela autocontida (sem rede) e gerada a partir da fonte', () => {
  const tela = mcp('tela.ts');
  assert.match(tela, /csp: \{ connectDomains: \[\], resourceDomains: \[\] \}/, 'tela com acesso à rede');
  const fonte = crm('mcp-tela', 'tela.ts');
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|EventSource/.test(fonte), 'tela fala com a rede fora da ponte do App');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'apps', 'crm', 'src', 'lib', 'mcp', 'tela-html.generated.ts')), 'rode pnpm tela:gerar');
});

test('9: automações e chatbot fora do conector; Fluxos só visualização', () => {
  const dir = path.join(__dirname, '..', 'apps', 'crm', 'src', 'lib', 'mcp');
  const fontes = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.generated.ts'));
  for (const f of fontes) {
    const src = mcp(f);
    // Nem leitura: tabelas das automações/chatbot/agents e as chaves de config deles (qualquer aspa).
    assert.ok(!/\.from\(\s*["'`](automacoes|automacao_\w+|chatbot_\w+|agents)["'`]/.test(src), `${f}: conector lendo automações/chatbot`);
    // Exceções exatas: o interruptor das AÇÕES do próprio conector (o servidor lê;
    // o valor nunca volta ao Claude) e a lista de checks barrados na saúde.
    const semExcecoes = src
      .replace('const CHAVE_ATIVAS = "sistema_automacoes_ativas";', '')
      .replace('new Set(["runs_presos", "chatbot_erro"])', '');
    assert.ok(!/["'`](chatbot_\w+|sistema_automacoes_ativas)["'`]/.test(semExcecoes), `${f}: chave de config de automação/chatbot no conector`);
    // Do módulo de automações o conector só usa criarTarefa (ação "Criar tarefa" do quadro).
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'`]@\/lib\/actions\/automacoes(-[\w-]+)?["'`]/g)) {
      assert.equal(m[2], undefined, `${f}: importa ${m[0]}`);
      assert.deepEqual(m[1].split(',').map((x) => x.trim()).filter(Boolean), ['criarTarefa'], `${f}: usa mais que criarTarefa das automações`);
    }
    // Fluxos: nada que liga, desliga, edita ou muda o escopo — e nada das
    // leituras que expõem contatos (telefones sem máscara) ou somam o chatbot.
    for (const proibido of ['@/lib/actions/fluxos', '@/lib/actions/chatbot', 'alternarAtivoFluxo', 'salvarEscopo', 'escopoSchema']) {
      assert.ok(!src.includes(proibido), `${f}: ${proibido} no conector (Fluxos são só visualização)`);
    }
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'`]@\/lib\/fluxos-queries["'`]/g)) {
      const nomes = m[1].split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean);
      for (const n of nomes) {
        assert.ok(['fetchFluxo', 'fetchFluxoMetricas', 'fetchFluxos', 'FluxosError'].includes(n), `${f}: ${n} de fluxos-queries no conector`);
      }
    }
  }
  // Nenhuma ferramenta com nome de automação/chatbot.
  for (const f of [...LEITURAS, 'acoes.ts']) {
    for (const m of mcp(f).matchAll(/registerAppTool\(\s*server,\s*"(\w+)"/g)) {
      assert.ok(!/automac|chatbot/.test(m[1]), `${f}: ferramenta ${m[1]}`);
    }
  }
  // O chatbot de boas-vindas mora em `fluxos`: as duas leituras usadas aqui o excluem
  // DENTRO do próprio corpo (corpo isolado até a próxima função exportada).
  const queries = crm('src', 'lib', 'fluxos-queries.ts');
  const corpo = (nome) => {
    const i = queries.indexOf(`export async function ${nome}(`);
    assert.ok(i >= 0, `fluxos-queries sem ${nome}`);
    const fim = queries.indexOf('\nexport ', i + 1);
    return queries.slice(i, fim < 0 ? undefined : fim);
  };
  for (const nome of ['fetchFluxo', 'fetchFluxos']) {
    assert.match(corpo(nome), /\.neq\("gatilho", GATILHO_CHATBOT\)/, `${nome} voltou a devolver o chatbot de boas-vindas`);
  }
  assert.match(queries, /const GATILHO_CHATBOT = "boas_vindas";/);
  // Funil de um fluxo só depois do fetchFluxo, com o id que ELE devolveu.
  const caixas = mcp('leituras-caixas.ts');
  const iFluxo = caixas.indexOf('await fetchFluxo(ctx.supabase, fluxo_id)');
  assert.ok(iFluxo > 0 && iFluxo < caixas.indexOf('fetchFluxoMetricas(ctx.supabase, fluxo.id'), 'funil de fluxo sem passar pelo fetchFluxo');
  // Lista de fluxos em modo estrito: enriquecimento que falha não vira "0 capturas".
  assert.match(caixas, /fetchFluxos\(ctx\.supabase, \{ estrito: true \}\)/);
  // A lista de teste do escopo (telefones/grupos) não sai do Engine: lerEscopo devolve só contagens.
  assert.match(caixas, /return \{ modo, contatos: conta\(v\.telefones\), grupos: conta\(v\.grupos\) \};/);
  // Saúde do sistema: os checks de automações e do chatbot não saem pelo conector.
  const gestao = mcp('leituras-gestao.ts');
  assert.match(gestao, /CHECKS_FORA_DO_CONECTOR: ReadonlySet<string> = new Set\(\["runs_presos", "chatbot_erro"\]\)/);
  assert.match(gestao, /const conexoes = g\.conexoes\.filter\(visivelNoConector\);/);
  assert.match(gestao, /const rotinas = g\.fluxos\.filter\(visivelNoConector\);/);
  assert.ok(!/g\.(conexoes|fluxos)\.map\(/.test(gestao), 'checks sem o filtro de automações');
  // O consentimento diz isso com todas as letras.
  const cap = mcp('capacidades.ts');
  assert.match(cap, /"Não vê nem mexe em automações e no chatbot de boas-vindas\.",/);
  assert.match(cap, /"Não liga, não desliga e não edita fluxos, nem muda o escopo de envio: só mostra os números\.",/);
});

test('10: conector quieto — só age quando a pessoa chama o Easy Control', () => {
  const regra = (mcp('comum.ts').match(/export const SO_QUANDO_CHAMADO =\n([\s\S]*?);\n/) ?? [])[1] ?? '';
  assert.match(regra, /use SOMENTE se a pessoa digitou um comando \/easy-… ou pediu ao Easy Control \(ou Engine\) pelo nome/);
  assert.match(regra, /Assunto parecido não basta/);
  // Na descrição de CADA ferramenta: o Claude pode carregar uma só, sem as instruções.
  for (const f of LEITURAS) {
    for (const bloco of blocosFerramenta(mcp(f))) {
      const nome = (bloco.match(/^\s*server,\s*"(\w+)"/) ?? [])[1];
      assert.match(bloco, /\n\s+description:\s*\n\s+SO_QUANDO_CHAMADO \+\n/, `${nome}: sem a regra, entra em conversa que não é do Easy Control`);
      // "Quando a pessoa pede para criar uma tarefa" vale para qualquer conversa.
      assert.ok(!/Quando a pessoa ped\w+ para/.test(bloco), `${nome}: gatilho genérico (diga "pede ao Easy Control para")`);
    }
  }
  const instrucoes = ferramentas.slice(ferramentas.indexOf('export const INSTRUCOES_SERVIDOR = ['));
  const primeira = (instrucoes.match(/\n\s+"([^\n]*)",\n/) ?? [])[1] ?? '';
  assert.match(primeira, /^Use este conector SOMENTE quando a pessoa chamar o Easy Control/, 'a regra tem de abrir as instruções');
  assert.match(instrucoes, /Fora disso, aja como se ele não existisse: não chame ferramenta, não abra tela, não ofereça/);
  assert.match(instrucoes, /mudou o assunto, volte à conversa normal/);
  assert.match(mcp('capacidades.ts'), /"Não entra na conversa normal: /, 'o consentimento não diz que o conector fica quieto');
});
