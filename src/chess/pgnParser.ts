import { Chess } from 'chess.js';
import type {
  ArrowKind,
  BoardArrow,
  BoardCircle,
  Color,
  GameRecord,
  MoveNode,
  PieceSymbol,
  Square,
} from '../types/chess';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const COLOR_MAP: Record<string, { kind: ArrowKind; hex: string }> = {
  G: { kind: 'best', hex: '#36b984' },
  R: { kind: 'threat', hex: '#e55b5b' },
  B: { kind: 'plan', hex: '#559df6' },
  Y: { kind: 'opponent', hex: '#dfa13e' },
};

const HEX_TO_COLOR_CODE: Record<string, string> = {
  '#36b984': 'G',
  '#e55b5b': 'R',
  '#559df6': 'B',
  '#dfa13e': 'Y',
};

const INLINE_GLYPH_TO_NAG: Record<string, number> = {
  '!': 1,
  '?': 2,
  '!!': 3,
  '??': 4,
  '!?': 5,
  '?!': 6,
};

interface CommentParsed {
  text: string;
  arrows: BoardArrow[];
  circles: BoardCircle[];
}

export function parsePgnComment(raw: string): CommentParsed {
  const arrows: BoardArrow[] = [];
  const circles: BoardCircle[] = [];

  let cleaned = raw;

  // [%cal Ge2e4,Rd7d5]
  cleaned = cleaned.replace(/\[%cal\s+([^\]]+)\]/g, (_, body: string) => {
    for (const token of body.split(',')) {
      const t = token.trim();
      const m = t.match(/^([GRBYgrby])([a-h][1-8])([a-h][1-8])$/);
      if (m) {
        const meta = COLOR_MAP[m[1].toUpperCase()] ?? COLOR_MAP.G;
        arrows.push({
          from: m[2] as Square,
          to: m[3] as Square,
          kind: meta.kind,
          color: meta.hex,
        });
      }
    }
    return '';
  });

  // [%csl Ge4,Rd5]
  cleaned = cleaned.replace(/\[%csl\s+([^\]]+)\]/g, (_, body: string) => {
    for (const token of body.split(',')) {
      const t = token.trim();
      const m = t.match(/^([GRBYgrby])([a-h][1-8])$/);
      if (m) {
        const meta = COLOR_MAP[m[1].toUpperCase()] ?? COLOR_MAP.G;
        circles.push({ square: m[2] as Square, color: meta.hex });
      }
    }
    return '';
  });

  // Strip engine/clock metadata tags like [%clk 0:05:00] or [%eval +0.35]
  cleaned = cleaned.replace(/\[%(?:clk|eval|emt|timestamp)\s+[^\]]+\]/g, '');

  return {
    text: cleaned.replace(/\s+/g, ' ').trim(),
    arrows,
    circles,
  };
}

type Token =
  | { type: 'comment'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'nag'; value: number }
  | { type: 'result'; value: string }
  | { type: 'san'; value: string; inlineNag?: number };

function tokenizeMoveText(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // PGN "%" escape line (starts at column 0)
    if (ch === '%' && (i === 0 || src[i - 1] === '\n')) {
      const end = src.indexOf('\n', i + 1);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    // Brace comment {...} (non-nesting per PGN standard)
    if (ch === '{') {
      const end = src.indexOf('}', i + 1);
      if (end === -1) {
        tokens.push({ type: 'comment', value: src.slice(i + 1) });
        break;
      }
      tokens.push({ type: 'comment', value: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }

    // Semicolon line comment ;...\n
    if (ch === ';') {
      const end = src.indexOf('\n', i + 1);
      if (end === -1) {
        tokens.push({ type: 'comment', value: src.slice(i + 1) });
        break;
      }
      tokens.push({ type: 'comment', value: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }

    // NAG $1..$255
    if (ch === '$') {
      let j = i + 1;
      while (j < n && /\d/.test(src[j])) j++;
      const num = parseInt(src.slice(i + 1, j), 10);
      if (!Number.isNaN(num)) tokens.push({ type: 'nag', value: num });
      i = j;
      continue;
    }

    // Word token — stop before `$` as well so attached NAGs like `Nf3!$14` split cleanly
    let j = i;
    while (j < n && !/[\s{}();$]/.test(src[j])) j++;
    const word = src.slice(i, j);
    i = j;

    if (!word) continue;

    // Result tokens
    if (word === '1-0' || word === '0-1' || word === '1/2-1/2' || word === '*') {
      tokens.push({ type: 'result', value: word });
      continue;
    }

    // Skip standalone move numbers ("1.", "12...", "...") and archaic "e.p." markers
    if (/^\d*\.+$/.test(word) || word.toLowerCase() === 'e.p.') {
      continue;
    }

    // Strip embedded move number prefix like "1.e4" or "12...Nf6"
    let cleanWord = word.replace(/^\d+\.+/, '').replace(/^\.+/, '');
    if (!cleanWord) continue;

    // Extract trailing inline annotation glyphs (e.g. "Nxe5!?")
    let inlineNag: number | undefined;
    const glyphMatch = cleanWord.match(/(!!|\?\?|!\?|\?!|!|\?)$/);
    if (glyphMatch) {
      inlineNag = INLINE_GLYPH_TO_NAG[glyphMatch[1]];
      cleanWord = cleanWord.slice(0, -glyphMatch[1].length);
    }

    // Normalize zeroes in castling (0-0 -> O-O)
    if (cleanWord === '0-0' || cleanWord === '0-0+' || cleanWord === '0-0#') {
      cleanWord = cleanWord.replace(/^0-0/, 'O-O');
    } else if (cleanWord === '0-0-0' || cleanWord === '0-0-0+' || cleanWord === '0-0-0#') {
      cleanWord = cleanWord.replace(/^0-0-0/, 'O-O-O');
    }

    if (cleanWord) {
      tokens.push({ type: 'san', value: cleanWord, inlineNag });
    }
  }

  return tokens;
}

const PGN_HEADER_LINE_RE = /^\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]\s*$/;

/**
 * Splits a raw multi-PGN string into individual PGN game chunks safely,
 * ignoring `[Tag "..."]` inside `{...}` / `;` comments and supporting escaped quotes in headers.
 */
export function splitMultiPgn(raw: string): string[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];

  const games: string[] = [];
  const lines = text.split('\n');
  let current: string[] = [];
  let inHeaders = false;
  let sawBlankAfterHeader = false;
  let seenMoves = false;
  let inBraceComment = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Detect start of a new game: a PGN header line outside comments after moves or header-only block
    const isHeaderLine = !inBraceComment && PGN_HEADER_LINE_RE.test(trimmed);

    if (isHeaderLine && (seenMoves || sawBlankAfterHeader)) {
      const chunk = current.join('\n').trim();
      if (chunk) games.push(chunk);
      current = [line];
      inHeaders = true;
      sawBlankAfterHeader = false;
      seenMoves = false;
      continue;
    }

    if (isHeaderLine) {
      inHeaders = true;
      current.push(line);
      continue;
    }

    if (!trimmed) {
      if (inHeaders) {
        inHeaders = false;
        sawBlankAfterHeader = true;
      }
      current.push(line);
      continue;
    }

    // Ignore PGN `%` escape lines when determining whether movetext started
    if (line.startsWith('%') && !inBraceComment) {
      current.push(line);
      continue;
    }

    inHeaders = false;
    sawBlankAfterHeader = false;
    seenMoves = true;
    current.push(line);

    // Track non-nesting `{...}` brace comments while respecting `;` line comments
    for (let k = 0; k < line.length; k++) {
      const c = line[k];
      if (inBraceComment) {
        if (c === '}') inBraceComment = false;
      } else {
        if (c === ';') break;
        if (c === '{') inBraceComment = true;
      }
    }
  }

  const last = current.join('\n').trim();
  if (last) games.push(last);
  return games;
}

function makeId(prefix = 'g'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function tryLoadFen(rawFen: string): Chess | null {
  const clean = rawFen.trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  try {
    return new Chess(clean);
  } catch {
    // Support 4-field EPD/FEN by appending default halfmove/fullmove clocks
    const parts = clean.split(' ');
    if (parts.length === 4) {
      try {
        return new Chess(`${clean} 0 1`);
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseSinglePgnChunk(
  chunk: string,
  source: GameRecord['source'] = 'pgn'
): GameRecord | null {
  const cleanChunk = chunk.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const headers: Record<string, string> = {};
  const lines = cleanChunk.split('\n');
  const moveLines: string[] = [];
  let readingHeaders = true;

  for (const line of lines) {
    const trimmed = line.trim();
    if (readingHeaders && PGN_HEADER_LINE_RE.test(trimmed)) {
      const m = trimmed.match(PGN_HEADER_LINE_RE);
      if (m) headers[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
    } else {
      if (trimmed) readingHeaders = false;
      moveLines.push(line);
    }
  }

  // Check if user pasted a raw FEN (4-field or 6-field) directly instead of PGN
  const trimmedChunk = cleanChunk.trim();
  if (
    Object.keys(headers).length === 0 &&
    /^([pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+\s+[wb]\s+[KQkq-]+\s+(?:-|([a-h][36]))(?:\s+\d+\s+\d+)?$/.test(
      trimmedChunk
    )
  ) {
    const parsedFenChess = tryLoadFen(trimmedChunk);
    if (parsedFenChess) {
      headers['FEN'] = parsedFenChess.fen();
      headers['SetUp'] = '1';
      moveLines.length = 0;
    }
  }

  let initialFen = START_FEN;
  let initialChess: Chess;
  if (headers['FEN'] !== undefined) {
    const loaded = tryLoadFen(headers['FEN']);
    if (!loaded) {
      // Explicit FEN tag is corrupted/illegal — reject instead of fabricating a starting position
      return null;
    }
    initialChess = loaded;
    initialFen = loaded.fen();
    headers['FEN'] = initialFen;
  } else {
    initialChess = new Chess();
  }

  const rootId = 'n0';
  const startMoveNum = parseInt(initialFen.split(' ')[5] || '1', 10) || 1;
  const startTurn = initialChess.turn() as Color;

  const nodes: Record<string, MoveNode> = {
    [rootId]: {
      id: rootId,
      ply: 0,
      moveNumber: startMoveNum,
      color: startTurn,
      san: '',
      uci: '',
      fen: initialFen,
      fenBefore: initialFen,
      nags: [],
      arrows: [],
      circles: [],
      parentId: null,
      children: [],
    },
  };

  let nodeCounter = 1;
  const tokens = tokenizeMoveText(moveLines.join('\n'));
  let parsedResult: string | undefined;

  // Iterative variation parser (immune to stack overflow on deeply nested `(((`)
  interface ParseFrame {
    currentId: string;
    lastSiblingParentId: string;
    broken: boolean;
  }

  const stack: ParseFrame[] = [
    { currentId: rootId, lastSiblingParentId: rootId, broken: false },
  ];
  const chess = new Chess(initialFen);
  let chessNodeId = rootId;

  for (let pos = 0; pos < tokens.length; pos++) {
    const tok = tokens[pos];
    const frame = stack[stack.length - 1];

    if (tok.type === 'rparen') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    if (tok.type === 'lparen') {
      stack.push({
        currentId: frame.lastSiblingParentId,
        lastSiblingParentId: frame.lastSiblingParentId,
        broken: frame.broken,
      });
      continue;
    }

    if (tok.type === 'result') {
      if (stack.length === 1) {
        parsedResult = tok.value;
      }
      continue;
    }

    if (frame.broken) continue;

    if (tok.type === 'comment') {
      const parsed = parsePgnComment(tok.value);
      const target = nodes[frame.currentId];
      if (target) {
        if (parsed.text) {
          target.comment = target.comment ? `${target.comment}\n${parsed.text}` : parsed.text;
        }
        if (parsed.arrows.length) target.arrows.push(...parsed.arrows);
        if (parsed.circles.length) target.circles.push(...parsed.circles);
      }
      continue;
    }

    if (tok.type === 'nag') {
      const target = nodes[frame.currentId];
      if (target && !target.nags.includes(tok.value)) {
        target.nags.push(tok.value);
      }
      continue;
    }

    if (tok.type === 'san') {
      const parentNode = nodes[frame.currentId];
      if (!parentNode) {
        frame.broken = true;
        continue;
      }

      if (chessNodeId !== parentNode.id) {
        try {
          chess.load(parentNode.fen);
          chessNodeId = parentNode.id;
        } catch {
          frame.broken = true;
          continue;
        }
      }

      let moved = null;
      try {
        moved = chess.move(tok.value);
      } catch {
        // Permissive fallback for Russian SAN or stray check/mate suffixes
        const fallbackSan = tok.value
          .replace(/^Кр/, 'K')
          .replace(/^Ф/, 'Q')
          .replace(/^Л/, 'R')
          .replace(/^С/, 'B')
          .replace(/^К/, 'N')
          .replace(/=Ф/, '=Q')
          .replace(/=Л/, '=R')
          .replace(/=С/, '=B')
          .replace(/=К/, '=N')
          .replace(/[+#]+$/, '');
        try {
          moved = chess.move(fallbackSan);
        } catch {
          moved = null;
        }
      }

      if (!moved) {
        // Stop applying moves in this branch so later moves aren't spliced onto the wrong turn
        frame.broken = true;
        chessNodeId = '';
        continue;
      }

      const newId = `n${nodeCounter++}`;
      const uci = `${moved.from}${moved.to}${moved.promotion ?? ''}`;
      const ply = parentNode.ply + 1;
      const fenParts = parentNode.fen.split(' ');
      const moveNumber = parseInt(fenParts[5] || '1', 10) || 1;
      const nextFen = chess.fen();

      const newNode: MoveNode = {
        id: newId,
        ply,
        moveNumber,
        color: moved.color as Color,
        san: moved.san,
        uci,
        from: moved.from as Square,
        to: moved.to as Square,
        promotion: moved.promotion as PieceSymbol | undefined,
        fen: nextFen,
        fenBefore: parentNode.fen,
        nags: tok.inlineNag ? [tok.inlineNag] : [],
        arrows: [],
        circles: [],
        parentId: frame.currentId,
        children: [],
      };

      nodes[newId] = newNode;
      parentNode.children.push(newId);
      frame.lastSiblingParentId = frame.currentId;
      frame.currentId = newId;
      chessNodeId = newId;
    }
  }

  // Build mainlineIds by following children[0]
  const mainlineIds: string[] = [rootId];
  let cursor = rootId;
  while (nodes[cursor] && nodes[cursor].children.length > 0) {
    cursor = nodes[cursor].children[0];
    mainlineIds.push(cursor);
  }

  // Reject completely empty garbage input unless it had valid headers or FEN
  if (mainlineIds.length <= 1 && Object.keys(headers).length === 0) {
    return null;
  }

  const white = headers['White'] || 'Белые';
  const black = headers['Black'] || 'Чёрные';
  const rawWElo = headers['WhiteElo'] ? parseInt(headers['WhiteElo'], 10) : NaN;
  const rawBElo = headers['BlackElo'] ? parseInt(headers['BlackElo'], 10) : NaN;
  const whiteElo = Number.isFinite(rawWElo) && rawWElo > 0 ? rawWElo : undefined;
  const blackElo = Number.isFinite(rawBElo) && rawBElo > 0 ? rawBElo : undefined;
  const event = headers['Event'] || 'Анализ партии';
  const date = headers['Date'] || new Date().toISOString().slice(0, 10).replace(/-/g, '.');
  const headerResult = headers['Result'];
  const result =
    headerResult && headerResult !== '*' && headerResult !== '?'
      ? headerResult
      : parsedResult || headerResult || '*';
  const title =
    headers['White'] || headers['Black']
      ? `${white} — ${black}`
      : headers['FEN']
        ? 'Позиция (FEN)'
        : 'Импортированная партия';

  return {
    id: makeId('game'),
    title,
    white,
    black,
    whiteElo,
    blackElo,
    result,
    date,
    event,
    site: headers['Site'],
    headers: { ...headers, Result: result },
    initialFen,
    rootId,
    nodes,
    mainlineIds,
    source,
    importedAt: Date.now(),
    rawPgn: cleanChunk,
  };
}

export function parseMultiPgn(raw: string, source: GameRecord['source'] = 'pgn'): GameRecord[] {
  const chunks = splitMultiPgn(raw);
  const games: GameRecord[] = [];
  for (const chunk of chunks) {
    const g = parseSinglePgnChunk(chunk, source);
    if (g) games.push(g);
  }
  return games;
}

export function createEmptyGame(initialFen = START_FEN, title = 'Новая партия'): GameRecord {
  const chess = tryLoadFen(initialFen) ?? new Chess();
  const cleanFen = chess.fen();
  const rootId = 'n0';
  const moveNumber = parseInt(cleanFen.split(' ')[5] || '1', 10) || 1;
  return {
    id: makeId('game'),
    title,
    white: 'Белые',
    black: 'Чёрные',
    result: '*',
    date: new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
    event: 'Свободный анализ',
    headers:
      cleanFen === START_FEN
        ? { Event: 'Свободный анализ', White: 'Белые', Black: 'Чёрные', Result: '*' }
        : { Event: title, White: 'Белые', Black: 'Чёрные', Result: '*', SetUp: '1', FEN: cleanFen },
    initialFen: cleanFen,
    rootId,
    nodes: {
      [rootId]: {
        id: rootId,
        ply: 0,
        moveNumber,
        color: chess.turn() as Color,
        san: '',
        uci: '',
        fen: cleanFen,
        fenBefore: cleanFen,
        nags: [],
        arrows: [],
        circles: [],
        parentId: null,
        children: [],
      },
    },
    mainlineIds: [rootId],
    source: cleanFen === START_FEN ? 'pgn' : 'editor',
    importedAt: Date.now(),
    rawPgn: '',
  };
}

export function addMoveToGame(
  game: GameRecord,
  parentId: string,
  from: Square,
  to: Square,
  promotion?: PieceSymbol
): { game: GameRecord; newNodeId: string } | null {
  const parent = game.nodes[parentId];
  if (!parent) return null;

  let chess: Chess;
  try {
    chess = new Chess(parent.fen);
  } catch {
    return null;
  }
  let moved = null;
  try {
    moved = chess.move({ from, to, promotion });
  } catch {
    return null;
  }
  if (!moved) return null;

  const uci = `${moved.from}${moved.to}${moved.promotion ?? ''}`;
  // If an identical child move already exists, navigate to it instead of duplicating
  for (const childId of parent.children) {
    if (game.nodes[childId]?.uci === uci) {
      return { game, newNodeId: childId };
    }
  }

  let newId = `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  while (game.nodes[newId]) {
    newId = `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }
  const moveNumber = parseInt(parent.fen.split(' ')[5] || '1', 10) || 1;

  const newNode: MoveNode = {
    id: newId,
    ply: parent.ply + 1,
    moveNumber,
    color: moved.color as Color,
    san: moved.san,
    uci,
    from: moved.from as Square,
    to: moved.to as Square,
    promotion: moved.promotion as PieceSymbol | undefined,
    fen: chess.fen(),
    fenBefore: parent.fen,
    nags: [],
    arrows: [],
    circles: [],
    parentId,
    children: [],
  };

  const nextNodes: Record<string, MoveNode> = {
    ...game.nodes,
    [parentId]: {
      ...parent,
      children: [...parent.children, newId],
    },
    [newId]: newNode,
  };

  // Recompute mainlineIds following children[0]
  const mainlineIds: string[] = [game.rootId];
  let cur = game.rootId;
  while (nextNodes[cur] && nextNodes[cur].children.length > 0) {
    cur = nextNodes[cur].children[0];
    mainlineIds.push(cur);
  }

  return {
    game: {
      ...game,
      nodes: nextNodes,
      mainlineIds,
    },
    newNodeId: newId,
  };
}

function serializeComment(node: MoveNode): string {
  const parts: string[] = [];
  if (node.comment?.trim()) {
    // Prevent unescaped braces in user notes from breaking PGN comment boundaries
    parts.push(node.comment.trim().replace(/\{/g, '(').replace(/\}/g, ')'));
  }
  if (Array.isArray(node.arrows) && node.arrows.length) {
    const cal = node.arrows
      .map((a) => {
        const code =
          (a.color ? HEX_TO_COLOR_CODE[a.color.toLowerCase()] : undefined) ??
          (a.kind === 'threat' ? 'R' : a.kind === 'plan' ? 'B' : a.kind === 'opponent' ? 'Y' : 'G');
        return `${code}${a.from}${a.to}`;
      })
      .join(',');
    parts.push(`[%cal ${cal}]`);
  }
  if (Array.isArray(node.circles) && node.circles.length) {
    const csl = node.circles
      .map((c) => `${HEX_TO_COLOR_CODE[c.color.toLowerCase()] ?? 'G'}${c.square}`)
      .join(',');
    parts.push(`[%csl ${csl}]`);
  }
  return parts.length ? `{ ${parts.join(' ')} }` : '';
}

function escapePgnHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function emitNags(nags: number[], out: string[]): void {
  for (const n of nags) {
    if (Number.isInteger(n) && n >= 0) {
      out.push(`$${n}`);
    }
  }
}

export function exportGameToPgn(game: GameRecord): string {
  const headerLines: string[] = [];
  const defaultHeaders: Record<string, string> = {
    Event: game.event || 'ChessForge',
    Site: game.site || 'ChessForge PWA',
    Date: game.date || '????.??.??',
    Round: game.headers['Round'] || '?',
    White: game.white || 'Белые',
    Black: game.black || 'Чёрные',
    Result: game.result || '*',
    ...game.headers,
  };
  if (game.eco) {
    defaultHeaders['ECO'] = game.eco.code;
    defaultHeaders['Opening'] = game.eco.name;
  }
  if (game.initialFen !== START_FEN) {
    defaultHeaders['SetUp'] = '1';
    defaultHeaders['FEN'] = game.initialFen;
  }

  for (const [k, v] of Object.entries(defaultHeaders)) {
    if (v !== undefined && v !== '') {
      headerLines.push(`[${k} "${escapePgnHeaderValue(String(v))}"]`);
    }
  }

  const out: string[] = [];
  const root = game.nodes[game.rootId];
  const rootComment = root ? serializeComment(root) : '';
  if (rootComment) out.push(rootComment);

  const visited = new Set<string>();
  function walk(nodeId: string, forceMoveNum: boolean) {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = game.nodes[nodeId];
    if (!node || !Array.isArray(node.children) || node.children.length === 0) return;

    const [mainChildId, ...variations] = node.children;
    const main = game.nodes[mainChildId];
    if (!main || visited.has(mainChildId)) return;

    if (main.color === 'w') {
      out.push(`${main.moveNumber}.`);
    } else if (forceMoveNum) {
      out.push(`${main.moveNumber}...`);
    }

    out.push(main.san);
    emitNags(Array.isArray(main.nags) ? main.nags : [], out);

    const cmt = serializeComment(main);
    if (cmt) out.push(cmt);

    for (const varId of variations) {
      const vNode = game.nodes[varId];
      if (!vNode || visited.has(varId)) continue;
      out.push('(');
      if (vNode.color === 'w') out.push(`${vNode.moveNumber}.`);
      else out.push(`${vNode.moveNumber}...`);
      out.push(vNode.san);
      emitNags(Array.isArray(vNode.nags) ? vNode.nags : [], out);
      const vCmt = serializeComment(vNode);
      if (vCmt) out.push(vCmt);
      walk(varId, Boolean(vCmt));
      out.push(')');
    }

    walk(mainChildId, variations.length > 0 || Boolean(cmt));
  }

  walk(game.rootId, true);
  out.push(game.result || '*');

  return `${headerLines.join('\n')}\n\n${out.join(' ')}\n`;
}
