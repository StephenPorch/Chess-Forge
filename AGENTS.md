# AGENTS.md — Chess_Forge (PWA «ChessForge»)

Офлайн-PWA для комплексной шахматной подготовки: мульти-PGN анализ, досье и мимикрия стиля соперников, отработка дебютов (SRS), тактики (адаптивный рейтинг + Метод Дятла), классические этюды, интерактивные уроки и игра против ИИ.

## Стек и архитектура
- **Стек:** `React 18`, `TypeScript`, `Vite 5`, `Tailwind CSS 3`, `lucide-react`, `chess.js`, `dexie` (IndexedDB), однопоточный `Stockfish WASM` (lite NNUE, без `SharedArrayBuffer` / `COOP` / `COEP`).
- **Репозиторий и деплой:** ветка `main`, remote `https://github.com/StephenPorch/Chess-Forge.git`, GitHub Pages `https://stephenporch.github.io/Chess-Forge/` (`.github/workflows/deploy.yml`).
- **Трекер:** [Трекер задач.md](../Tracker/03_Chess_Forge/%D0%A2%D1%80%D0%B5%D0%BA%D0%B5%D1%80%20%D0%B7%D0%B0%D0%B4%D0%B0%D1%87.md) (`CF-01..CF-07`).
- **Статус:** см. [STATUS.md](STATUS.md).

## Облачная гигиена и сборка (строго!)
- **Запрещено** запускать `npm install` и хранить `node_modules/`, `.vite/`, кэши сборок или `.env` в `<GDrive>\05_Личное_и_Пет-проекты\Chess_Forge`.
- **Рабочая сборка вне облака:**
  - `Zemichev-EI` (работа): `C:\Projects\_work\chess-forge`
  - `STEPHEN-PORCH` (дом): `D:\Slop\chess-forge`
  - `Cloud Linux`: `/tmp/_work/chess-forge`
- В `<GDrive>\05_Личное_и_Пет-проекты\Chess_Forge` переносятся только исходники (`src/`, `public/`, `scripts/`, конфиги, `AGENTS.md`, `STATUS.md`) и чистый билд `dist/`.

## Быстрый запуск локально (без `node_modules`)
- Двойной клик по `Запустить ChessForge.cmd` (или `node scripts/serve-local.mjs [--app]`) поднимает встроенный HTTP-сервер для `dist/` на `http://127.0.0.1:4173/` прямо из Google Drive и открывает окно приложения (повторный клик просто открывает браузер без конфликта портов).

## Команды (выполнять в `_work\chess-forge`)
- `npm.cmd install` — установка зависимостей.
- `npm.cmd run dev` — локальный dev-сервер Vite.
- `npm.cmd run build` — проверка типов (`tsc --noEmit`) + production-сборка `dist/`.
- `npm.cmd test` — запуск unit-тестов (`scripts/unit-tests.mjs`).
- `npm.cmd run validate:content` — движковая валидация встроенного контента (`scripts/validate-content.mjs`).

## Ограничения
- Весь встроенный учебный контент (задачи, этюды, уроки, дебюты) обязан проходить проверку `chess.js` + Stockfish без ошибок.
- BYOK LLM-ключи хранятся исключительно в `localStorage` браузера пользователя и никогда не пишутся в файлы репозитория.
