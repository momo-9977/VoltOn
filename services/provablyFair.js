const crypto = require('crypto');

function generateServerSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function hashSeed(serverSeed) {
  return crypto
    .createHash('sha256')
    .update(String(serverSeed ?? ''))
    .digest('hex');
}

function getFloatResult(serverSeed, clientSeed, nonce, cursor = 0) {
  const hmac = crypto.createHmac('sha256', String(serverSeed ?? ''));
  hmac.update(`${String(clientSeed ?? '')}:${Number(nonce) || 0}:${Number(cursor) || 0}`);
  const hex = hmac.digest('hex');
  const intVal = parseInt(hex.substring(0, 8), 16);
  // القسمة على 2^32 (0x100000000) تضمن أن النتيجة دائماً >= 0 وأصغر قطعا من 1
  return intVal / 0x100000000;
}

function generateFloats(serverSeed, clientSeed, nonce, count = 1) {
  const safeCount = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
  const floats = [];
  for (let i = 0; i < safeCount; i++) {
    floats.push(getFloatResult(serverSeed, clientSeed, nonce, i));
  }
  return floats;
}

function calculateCrashPoint(serverSeed, clientSeed, nonce, houseEdge = 0.02) {
  const edge = Math.max(0, Math.min(0.5, Number(houseEdge) || 0.02));
  const r = getFloatResult(serverSeed, clientSeed, nonce, 0);
  if (r < edge) return 1.00;
  const raw = (1 - edge) / (1 - r);
  return Math.max(1.00, Math.min(1000.00, Math.floor(raw * 100) / 100));
}

function generateMinesBoard(serverSeed, clientSeed, nonce, minesCount = 3, gridSize = 25) {
  const size = Math.max(2, Math.min(100, Math.floor(Number(gridSize) || 25)));
  const safeMines = Math.max(1, Math.min(size - 1, Math.floor(Number(minesCount) || 3)));

  const positions = Array.from({ length: size }, (_, i) => i);
  for (let i = positions.length - 1; i > 0; i--) {
    const r = getFloatResult(serverSeed, clientSeed, nonce, i);
    const j = Math.floor(r * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  return positions.slice(0, safeMines);
}

function calculateDiceRoll(serverSeed, clientSeed, nonce) {
  const r = getFloatResult(serverSeed, clientSeed, nonce, 0);
  return Math.min(100.00, Math.floor(r * 10001) / 100); // 0.00 to 100.00
}

function generateSlotGrid(serverSeed, clientSeed, nonce, symbolsCount = 7) {
  const totalSymbols = Math.max(3, Math.min(20, Math.floor(Number(symbolsCount) || 7)));
  // 5 columns x 3 rows
  const grid = [];
  let cursor = 0;

  for (let col = 0; col < 5; col++) {
    const column = [];
    for (let row = 0; row < 3; row++) {
      const r = getFloatResult(serverSeed, clientSeed, nonce, cursor++);
      let sym = 0;

      if (totalSymbols === 7) {
        // التوزيع الموزون الافتراضي: الرموز الأولى أكثر تكراراً والرمز 6 (Scatter) هو الأندر
        if (r < 0.24) sym = 0;
        else if (r < 0.45) sym = 1;
        else if (r < 0.63) sym = 2;
        else if (r < 0.78) sym = 3;
        else if (r < 0.90) sym = 4;
        else if (r < 0.965) sym = 5;
        else sym = 6;
      } else {
        // توزيع موزون ديناميكي لأي عدد رموز مخصص مع إبقاء الرمز الأخير نادر (3.5%)
        if (r >= 0.965) {
          sym = totalSymbols - 1;
        } else {
          const normalized = r / 0.965;
          sym = Math.min(totalSymbols - 2, Math.floor(Math.pow(normalized, 1.25) * (totalSymbols - 1)));
        }
      }

      column.push(sym);
    }
    grid.push(column);
  }
  return grid;
}

function verifyFairness({ game, serverSeed, clientSeed, nonce, houseEdge, minesCount, symbolsCount }) {
  const g = String(game || '').toLowerCase();
  const base = {
    serverSeedHash: hashSeed(serverSeed),
    clientSeed: String(clientSeed ?? ''),
    nonce: Number(nonce) || 0
  };

  if (g === 'crash') {
    return { ...base, result: calculateCrashPoint(serverSeed, clientSeed, nonce, houseEdge) };
  }
  if (g === 'mines') {
    return { ...base, result: generateMinesBoard(serverSeed, clientSeed, nonce, minesCount) };
  }
  if (g === 'dice') {
    return { ...base, result: calculateDiceRoll(serverSeed, clientSeed, nonce) };
  }
  if (g === 'slots' || g === 'slot') {
    return { ...base, result: generateSlotGrid(serverSeed, clientSeed, nonce, symbolsCount) };
  }
  return { ...base, float: getFloatResult(serverSeed, clientSeed, nonce, 0) };
}

module.exports = {
  generateServerSeed,
  hashSeed,
  getFloatResult,
  generateFloats,
  calculateCrashPoint,
  generateMinesBoard,
  calculateDiceRoll,
  generateSlotGrid,
  verifyFairness
};