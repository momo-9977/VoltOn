const crypto = require('crypto');

function generateServerSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function hashSeed(serverSeed) {
  return crypto.createHash('sha256').update(serverSeed).digest('hex');
}

function getFloatResult(serverSeed, clientSeed, nonce, cursor = 0) {
  const hmac = crypto.createHmac('sha256', serverSeed);
  hmac.update(`${clientSeed}:${nonce}:${cursor}`);
  const hex = hmac.digest('hex');
  const intVal = parseInt(hex.substring(0, 8), 16);
  return intVal / 0xffffffff;
}

function calculateCrashPoint(serverSeed, clientSeed, nonce, houseEdge = 0.02) {
  const r = getFloatResult(serverSeed, clientSeed, nonce, 0);
  if (r < houseEdge) return 1.00;
  const raw = (1 - houseEdge) / (1 - r);
  return Math.max(1.00, Math.min(1000.00, Math.floor(raw * 100) / 100));
}

function generateMinesBoard(serverSeed, clientSeed, nonce, minesCount = 3) {
  const positions = Array.from({ length: 25 }, (_, i) => i);
  for (let i = positions.length - 1; i > 0; i--) {
    const r = getFloatResult(serverSeed, clientSeed, nonce, i);
    const j = Math.floor(r * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  return positions.slice(0, minesCount);
}

function calculateDiceRoll(serverSeed, clientSeed, nonce) {
  const r = getFloatResult(serverSeed, clientSeed, nonce, 0);
  return Math.floor(r * 10001) / 100; // 0.00 to 100.00
}

function generateSlotGrid(serverSeed, clientSeed, nonce, symbolsCount = 7) {
  // 5 columns x 3 rows
  const grid = [];
  let cursor = 0;
  for (let col = 0; col < 5; col++) {
    const column = [];
    for (let row = 0; row < 3; row++) {
      const r = getFloatResult(serverSeed, clientSeed, nonce, cursor++);
      // Weighted distribution: lower indices appear more often, high index (Scatter=6) rarer
      let sym = 0;
      if (r < 0.24) sym = 0;
      else if (r < 0.45) sym = 1;
      else if (r < 0.63) sym = 2;
      else if (r < 0.78) sym = 3;
      else if (r < 0.90) sym = 4;
      else if (r < 0.965) sym = 5;
      else sym = 6; // Scatter / Bonus symbol
      column.push(sym);
    }
    grid.push(column);
  }
  return grid;
}

module.exports = {
  generateServerSeed,
  hashSeed,
  getFloatResult,
  calculateCrashPoint,
  generateMinesBoard,
  calculateDiceRoll,
  generateSlotGrid
};
