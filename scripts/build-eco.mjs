import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'eco.json');

const VOLUMES = ['a', 'b', 'c', 'd', 'e'];
const BASE_URL = 'https://raw.githubusercontent.com/lichess-org/chess-openings/master';

// Curated Russian translation prefixes for well-known opening families
const RU_PREFIXES = [
  ['Sicilian Defense', 'Сицилианская защита'],
  ['French Defense', 'Французская защита'],
  ['Caro-Kann Defense', 'Защита Каро-Канн'],
  ['Scandinavian Defense', 'Скандинавская защита'],
  ['Alekhine Defense', 'Защита Алехина'],
  ['Pirc Defense', 'Защита Пирца-Уфимцева'],
  ['Modern Defense', 'Современная защита'],
  ['Philidor Defense', 'Защита Филидора'],
  ['Russian Game', 'Русская партия'],
  ['Petrov', 'Русская партия'],
  ['Italian Game', 'Итальянская партия'],
  ['Ruy Lopez', 'Испанская партия'],
  ['Scotch Game', 'Шотландская партия'],
  ['Vienna Game', 'Венская партия'],
  ['King\'s Gambit', 'Королевский гамбит'],
  ['Bishop\'s Opening', 'Дебют слона'],
  ['Four Knights Game', 'Дебют четырёх коней'],
  ['Three Knights Opening', 'Дебют трёх коней'],
  ['Two Knights Defense', 'Защита двух коней'],
  ['Queen\'s Gambit Declined', 'Отказанный ферзевый гамбит'],
  ['Queen\'s Gambit Accepted', 'Принятый ферзевый гамбит'],
  ['Queen\'s Gambit', 'Ферзевый гамбит'],
  ['Slav Defense', 'Славянская защита'],
  ['Semi-Slav Defense', 'Полуславянская защита'],
  ['London System', 'Лондонская система'],
  ['Catalan Opening', 'Каталонское начало'],
  ['Nimzo-Indian Defense', 'Защита Нимцовича'],
  ['Queen\'s Indian Defense', 'Новоиндийская защита'],
  ['King\'s Indian Defense', 'Староиндийская защита'],
  ['King\'s Indian Attack', 'Староиндийское начало'],
  ['Grünfeld Defense', 'Защита Грюнфельда'],
  ['Benoni Defense', 'Защита Бенони'],
  ['Benko Gambit', 'Волжский гамбит'],
  ['Dutch Defense', 'Голландская защита'],
  ['English Opening', 'Английское начало'],
  ['Réti Opening', 'Дебют Рети'],
  ['Bird Opening', 'Дебют Бёрда'],
  ['Trompowsky Attack', 'Атака Тромповского'],
  ['Torre Attack', 'Атака Торре'],
  ['Colle System', 'Система Колле'],
  ['Bogo-Indian Defense', 'Защита Боголюбова'],
  ['Budapest Defense', 'Будапештский гамбит'],
  ['Old Indian Defense', 'Староиндийская защита (старая)'],
  ['Owen Defense', 'Защита Оуэна'],
  ['Nimzowitsch Defense', 'Защита Нимцовича (1...Nc6)'],
  ['Center Game', 'Центральный дебют'],
  ['Danish Gambit', 'Северный гамбит'],
  ['Ponziani Opening', 'Дебют Понциани'],
  ['Giuoco Piano', 'Тишайшая итальянка'],
  ['Evans Gambit', 'Гамбит Эванса'],
  ['Hungarian Defense', 'Венгерская защита'],
  ['Zukertort Opening', 'Дебют Цукерторта'],
  ['Queen\'s Pawn Game', 'Дебют ферзевой пешки'],
  ['King\'s Pawn Game', 'Дебют королевской пешки'],
];

function translateOpeningName(name) {
  for (const [en, ru] of RU_PREFIXES) {
    if (name === en) return ru;
    if (name.startsWith(en + ':')) {
      return ru + name.slice(en.length);
    }
    if (name.startsWith(en + ',')) {
      return ru + name.slice(en.length);
    }
  }
  return undefined;
}

function normalizeFenKey(fen) {
  return fen.split(' ').slice(0, 4).join(' ');
}

async function main() {
  const entries = {};
  let totalRows = 0;
  let validRows = 0;
  let failedRows = 0;

  for (const vol of VOLUMES) {
    const url = `${BASE_URL}/${vol}.tsv`;
    console.log(`Fetching ${url}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const text = await res.text();
    const lines = text.split(/\r?\n/).slice(1); // skip header eco\tname\tpgn

    for (const line of lines) {
      if (!line.trim()) continue;
      totalRows++;
      const [eco, name, pgn] = line.split('\t');
      if (!eco || !name || !pgn) continue;

      const chess = new Chess();
      const tokens = pgn.replace(/\d+\.\s*/g, '').trim().split(/\s+/).filter(Boolean);
      let ok = true;
      for (const san of tokens) {
        try {
          chess.move(san);
        } catch {
          ok = false;
          break;
        }
      }
      if (!ok) {
        failedRows++;
        continue;
      }

      const key = normalizeFenKey(chess.fen());
      const ruName = translateOpeningName(name);
      // Compact tuple: [eco, enName, ruName (or ''), pgn]
      // Prefer keeping the first or more specific entry if duplicate FEN
      if (!entries[key]) {
        entries[key] = ruName ? [eco, name, ruName, pgn] : [eco, name, '', pgn];
        validRows++;
      }
    }
  }

  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(entries), 'utf8');
  const stat = await fs.stat(OUT_FILE);
  console.log(
    `Done! ECO lines: ${validRows} valid (${totalRows} total, ${failedRows} failed). Size: ${(stat.size / 1024).toFixed(1)} KB -> ${OUT_FILE}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
