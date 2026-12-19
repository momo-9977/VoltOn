'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
process.chdir(__dirname);
const changes = [];
function validate(file, text) {
  if (file.endsWith('.js')) new vm.Script(text, { filename: file });
  if (file.endsWith('.html'))
    for (const script of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi))
      new vm.Script(script[1], { filename: file });
}
for (const file of [
  'services/voltMines.js',
  ...['index.html', 'style.css', 'mines.js', 'math.js', 'orbit.webp', 'cover.webp', 'loot.webp'].map(
    (s) => 'public/volt-mines/' + s,
  ),
]) {
  const source = fs.readFileSync('volt-mines-files/' + file);
  if (!source.length) throw Error('Empty file ' + file);
  if (/\.(js|html)$/.test(file)) validate(file, source.toString());
  if (fs.existsSync(file)) {
    if (!source.equals(fs.readFileSync(file)))
      throw Error('Existing custom file ' + file + ' — stopped without writing.');
  } else changes.push({ file, source });
}
function patch(file, edits) {
  const before = fs.readFileSync(file, 'utf8');
  let text = before.replace(/\r\n/g, '\n');
  for (const [find, replace, count = 1] of edits) {
    if (text.split(replace).length === count + 1) continue;
    if (text.split(find).length !== count + 1)
      throw Error('Unexpected version of ' + file + ' near ' + find + ' — no changes made.');
    text = text.split(find).join(replace);
  }
  validate(file, text);
  const source = before.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
  if (source !== before) changes.push({ file, before, source });
}
const before = "app.get('/api/public/bootstrap', async (req, res) => {";
const catalog = "await voltFlight.decorate(games.find(g => g.slug === 'volt-flight'));";
patch('server.js', [
  [
    before,
    "const voltMines = require('./services/voltMines').mount(app, {authUser, emitUserEvent});\n\n" + before,
  ],
  [catalog, catalog + "\n    await voltMines.decorate(games.find(g => g.slug === 'volt-mines'));"],
  [
    'await voltFlight.decorate(game);',
    "await voltFlight.decorate(game);\n    await voltMines.decorate(game);\n    await voltMines.decorate(related.find(g => g.slug === 'volt-mines'));",
  ],
  ['await voltFlight.init(db);', 'await voltFlight.init(db);\n  await voltMines.init(db);'],
]);
const launch = 'function launchNexoBetGame(slug, mode) {';
const casino = 'window.openGame = function (slug) {';
const display = [
  ["g.slug === 'volt-flight'", "['volt-flight','volt-mines'].includes(g.slug)", 6],
  [
    'VOLT FLIGHT : le compteur inclut des joueurs simulés.',
    'VOLT FLIGHT / VOLT MINES : les compteurs incluent les joueurs simulés.',
  ],
  [
    'VOLT FLIGHT: the count includes simulated players.',
    'VOLT FLIGHT / VOLT MINES: counts include simulated players.',
    2,
  ],
  [
    'VOLT FLIGHT: العداد يشمل اللاعبين الافتراضيين.',
    'VOLT FLIGHT / VOLT MINES: العدادات تشمل اللاعبين الافتراضيين.',
  ],
];
patch('public/index.html', [
  ...['getAuthToken()', 'tok'].map((token) => {
    const guard = 'PROTECTED_VIEWS.has(normalizedView) && !' + token;
    return [
      guard,
      guard +
        " && !(normalizedView==='game' && param==='volt-mines' && new URLSearchParams(extraQuery).get('play')==='demo')",
    ];
  }),
  [
    launch,
    launch +
      "\n      if(slug==='volt-mines' && !getAuthToken()){location.assign('/game/volt-mines?play=demo');return;}",
  ],
  ...display,
]);
patch('public/casino.html', [
  [
    casino,
    casino +
      "\n        if(slug==='volt-mines'){\n          if(getToken() && typeof window.navigateWithGlass==='function')window.navigateWithGlass('game',slug,'play=real');\n          else location.assign('/game/volt-mines?play='+(getToken()?'real':'demo'));\n          return;\n        }",
  ],
  ["if(game?.slug==='volt-flight')", "if(['volt-flight','volt-mines'].includes(game?.slug))"],
  ...display.map(([a, b, n]) => [a, b, a.startsWith('g.slug') ? 2 : n]),
  ...['a', 'b'].map((k) => [
    k + ".slug === 'volt-flight'",
    "['volt-flight','volt-mines'].includes(" + k + '.slug)',
  ]),
]);
const titleAnchor = "const titleEl = document.getElementById('stage-game-title');";
patch('public/game.html', [
  [
    titleAnchor,
    `if(!currentGameObj && currentSlug==='volt-mines' && currentToken && currentPlayMode==='real'){
            const pending = await fetch('/api/volt-mines/state',{cache:'no-store',headers});
            if(pending.ok){
              const oldRound = (await pending.json()).round;
              if(oldRound?.status==='open') currentGameObj={name:'VOLT MINES',slug:'volt-mines',provider:'VoltOn Originals',rtp:oldRound.rtp/100,game_url:'/volt-mines/index.html',is_active:1,allow_demo:0};
            }
          }
          ` + titleAnchor,
  ],
  ["currentSlug==='volt-flight'", "['volt-flight','volt-mines'].includes(currentSlug)", 3],
  [
    "if(vp)vp.style.minHeight='570px';",
    "if(vp)vp.style.minHeight=currentSlug==='volt-mines'?(vp.clientWidth<=760?'740px':'560px'):'570px';",
  ],
]);
patch('public/transactions.html', [
  [
    "b.game_slug==='volt-flight' && txRes?.ok",
    "['volt-flight','volt-mines'].includes(b.game_slug) && txRes?.ok",
  ],
]);
const adminPage = 'NexoAdminBG/games.html';
if (
  fs
    .readFileSync(adminPage, 'utf8')
    .includes("parseInt(document.getElementById('edit-players').value, 10) || 120")
) {
  const oldValue = "document.getElementById('edit-players').value = g.players_online ?? 120;";
  patch(adminPage, [
    [
      "const players_online = Math.max(0, parseInt(document.getElementById('edit-players').value, 10) || 120);",
      "const playersInput = parseInt(document.getElementById('edit-players').value, 10);\n      const players_online = Number.isFinite(playersInput) ? Math.max(0, Math.min(2147483647, playersInput)) : 120;",
    ],
    [
      oldValue,
      oldValue +
        "\n      document.getElementById('edit-players').previousElementSibling.textContent = ['volt-flight','volt-mines'].includes(g.slug) ? 'عدد اللاعبين الافتراضيين (يضاف للعدد الفعلي)' : 'عدد اللاعبين المتصلين (للعرض)';",
    ],
  ]);
} else
  patch('NexoAdminBG/games.html', [
    [
      "g.slug === 'volt-flight' ? 'عدد اللاعبين الافتراضيين",
      "['volt-flight','volt-mines'].includes(g.slug) ? 'عدد اللاعبين الافتراضيين",
    ],
  ]);
if (fs.existsSync('public/js/games.js')) {
  const open = 'function openGameArena(slug) {';
  patch('public/js/games.js', [
    [
      open,
      open +
        "\n  if(slug==='volt-mines'){location.assign('/game/volt-mines?play='+(state.token?'real':'demo'));return;}",
    ],
  ]);
}
if (fs.existsSync('public/js/app.js'))
  patch(
    'public/js/app.js',
    display.map(([a, b, n]) => [a, b, a.startsWith('g.slug') ? 2 : n]),
  );
if (process.argv.includes('--check'))
  console.log('Compatible. Pending:', changes.map((c) => c.file).join(', ') || 'none');
else {
  const written = [];
  try {
    for (const change of changes) {
      const { file, source } = change;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.vm-tmp';
      fs.writeFileSync(tmp, source, { flag: 'wx' });
      try {
        fs.renameSync(tmp, file);
      } catch (e) {
        fs.unlinkSync(tmp);
        throw e;
      }
      written.push(change);
    }
  } catch (e) {
    for (const { file, before } of written.reverse())
      if (before === undefined) fs.unlinkSync(file);
      else fs.writeFileSync(file, before);
    throw e;
  }
  console.log(
    changes.length
      ? 'VOLT MINES installed. ' + changes.map((c) => c.file).join(', ')
      : 'VOLT MINES already installed.',
  );
}
