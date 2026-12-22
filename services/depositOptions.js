'use strict';
const examples = new Set([
  '0x71c7656ec7ab88b098defb751b7401b5f6d8976f',
  '0x8f4a91c2eb773a109dd4e31902bc7a1109ef4412',
  '7xkxtg2cw87d97txjsdpbd5jbkhetqa83tzrujosgasu',
  'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
  'd8vfz4p1l37jdg9xyq2sk1mn8pq4rt6wxy',
  'ltc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el',
  'tqn9y2khesljw1chvwfmsmerdow5kcblse',
  'ty3hk7alguj2apu4bepx9reds2hbkstsdb',
]);

function parse(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : (raw ?? fallback);
  } catch {
    return fallback;
  }
}
function token(s) {
  return String(s)
    .toUpperCase()
    .replace(/[\s_()./-]+/g, '');
}
const groups = [
  ['TRON', 'TRC20', 'TRX', 'TRONTRC20', 'TRC20TRON', 'TRXTRC20', 'TRC20TRX'],
  ['Ethereum', 'ERC20', 'ETH', 'ETHERC20', 'ETHEREUMERC20', 'ERC20ETHEREUM'],
  ['BNB SmartChain', 'BEP20', 'BSC', 'BNB Smart Chain (BEP20)', 'BSCBEP20', 'BEP20BSC', 'BNBBEP20'],
  ['Polygon', 'MATIC', 'Polygon POS'],
  ['Solana', 'SOL', 'SPL', 'Solana SPL'],
  ['Bitcoin', 'BTC'],
  ['Litecoin', 'LTC'],
  ['Dogecoin', 'DOGE'],
].map((g) => g.map(token));
function family(n) {
  return groups.find((g) => g.includes(token(n)))?.[0] || token(n);
}
function networks(c) {
  const list = parse(c.networks_json, []);
  return Array.isArray(list) ? [...new Set(list.filter((n) => typeof n === 'string' && n.trim()))] : [];
}
function valid(n, v) {
  if (typeof v !== 'string' || examples.has(v.toLowerCase()) || !/^[A-Za-z0-9:._-]{14,160}$/.test(v))
    return false;
  switch (family(n)) {
    case 'TRON':
      return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v);
    case 'ETHEREUM':
    case 'BNBSMARTCHAIN':
    case 'POLYGON':
      return /^0x[0-9a-f]{40}$/i.test(v) && !/^0x0+$/i.test(v);
    case 'SOLANA':
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
    default:
      return true;
  }
}
function resolve(c, raw = parse(c.addresses_json, {})) {
  const list = networks(c),
    issues = [],
    values = new Map(),
    conflicts = new Set();
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') return { list, values: {}, issues: ['JSON'] };
  for (const [label, value] of Object.entries(raw)) {
    if (value == null || value === '') continue;
    const v = typeof value === 'string' ? value.trim() : '';
    if (examples.has(v.toLowerCase())) continue;
    const matches = list.filter((n) => family(n) === family(label));
    const n = list.includes(label) ? label : matches.length === 1 ? matches[0] : null;
    if (!n || !valid(n, v)) {
      issues.push(label);
      continue;
    }
    if (values.has(n) && values.get(n) !== v) {
      issues.push(n);
      conflicts.add(n);
    }
    values.set(n, v);
  }
  for (const n of conflicts) values.delete(n);
  return { list, values: Object.fromEntries(values), issues };
}
function addresses(c) {
  return resolve(c).values;
}
function bankReady(b) {
  return !!(
    b?.bank_name?.trim() &&
    b.beneficiary_name?.trim() &&
    b.rib_number?.trim() &&
    !['230780459182736450012388', '011780000019283746551241', '007780000918273645091815'].includes(
      b.rib_number.replace(/\D/g, ''),
    )
  );
}
async function available(db) {
  const banks = (
    await db.all('SELECT * FROM fiat_banks WHERE is_active=1 AND vo_enabled ORDER BY id')
  ).filter(bankReady);
  const methods = (
    await db.all(
      "SELECT * FROM fiat_methods WHERE is_active=1 AND vo_bank_id IS NOT NULL AND COALESCE(method_direction,'both') IN ('both','deposit') ORDER BY id",
    )
  ).filter(
    (m) => banks.some((b) => b.id === m.vo_bank_id) && m.min_amount > 0 && m.max_amount >= m.min_amount,
  );
  return { banks, methods };
}
async function cards(db) {
  const { banks, methods } = await available(db);
  return [
    ...banks.map((b) => ({
      id: b.id,
      bank_name: b.bank_name,
      vo_min: b.vo_min,
      vo_max: b.vo_max,
      vo_image: b.vo_image,
    })),
    ...methods.map((m) => ({
      id: m.vo_bank_id,
      method_id: m.id,
      bank_name: m.name,
      vo_min: m.min_amount,
      vo_max: m.max_amount,
      logo_text: m.logo_text,
    })),
  ];
}
module.exports = { addresses, networks, resolve, bankReady, available, cards };
