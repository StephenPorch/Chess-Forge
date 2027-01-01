---
version: 1.0
name: "ChessForge Design System (Obsidian × Pulse Hybrid)"
description: >-
  Mobile-first dark chess training studio combining tactile club aesthetics
  (Obsidian Club warm dark surfaces, floating capsule bottom dock, tactile pressable CTAs,
  editorial headings) with daily quest-path gamification (Pulse Arena Quest Path, XP progress,
  live combo feedback) and switchable UI palettes (obsidian, arena, pulse + light mode).
default_theme: dark
default_palette: obsidian
default_board: walnut
colors:
  bg: "#11100E"
  surface: "#1A1815"
  elevated: "#24211C"
  hover: "#2D2923"
  border-subtle: "rgba(235, 214, 180, 0.09)"
  border-strong: "rgba(235, 214, 180, 0.18)"
  text-primary: "#F5EFE6"
  text-secondary: "#BDB3A3"
  text-muted: "#807668"
  accent-primary: "#E0A74B"
  accent-primary-ink: "#171209"
  accent-streak: "#F08A3C"
  accent-emerald: "#34D399"
  accent-azure: "#6CB0F5"
  accent-crimson: "#E45D5D"
typography:
  display:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.12
  heading:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.25
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  mono-tabular:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 700
    fontVariantNumeric: "tabular-nums"
spacing:
  base: "4px"
  screen-x-mobile: "14px"
  board-x-mobile: "10px"
  touch-target-min: "44px"
rounded:
  card: "16px"
  card-hero: "18px"
  button: "12px"
  dock: "22px"
  sheet: "22px"
  board: "12px"
motion:
  press: "90ms ease"
  panel: "180ms cubic-bezier(0.22, 1, 0.36, 1)"
  progress: "320ms cubic-bezier(0.22, 1, 0.36, 1)"
  combo-pop: "200ms cubic-bezier(0.34, 1.56, 0.64, 1)"
---

# ChessForge — Дизайн-система (`DESIGN.md`)

> Целевой профиль: **тёмная тема по умолчанию · mobile-first (`390×844`) · тактильная геймификация · 3 переключаемые UI-палитры**.
> Референсы из локальной `design-library`: `Chess #1019343200`, `Art of Fauna #1758680064`, `Family #1975833472`, `Duolingo #1123551252`, `CRED #1814000077`, `raycast`, `spotify`.

---

## 1. Принципы и анти-слоп правила (`deslop-ui`)

1. **Доска — главный якорь.** На мобильном экране (`390×844`) в режимах с доской (`Тактика`, `Анализ`, `Против ИИ`, `Дебюты`, `Этюды`) связка *«верхняя полоса прогресса/нотации + доска + строка фидбэка/Stockfish + 1 ряд кнопок ≥ 44 px + парящий док»* обязана помещаться без вертикального скролла самой доски.
2. **Никаких вложенных рамок.** Одна поверхность = одна логическая карточка. Внутри карточки элементы разделяются отступами, фоном `--bg-elevated` или тонкими разделителями, а не вложенными обведёнными плитками.
3. **Убрать AI-слоп с `DashboardPage`:**
   - без иконки `Sparkles`, без eyebrow-заголовков (`ЦЕНТР ПОДГОТОВКИ...`), без склеенных технических строк (`Stockfish 19 · 3 865 ECO · ...`), без эмодзи `🔥` внутри текста (огонь серии — только цельный векторный чип-компонент).
4. **Цвет только по смыслу.** Интерфейсный хром спокойный. Насыщенные цвета зарезервированы под:
   - главный CTA и активный шаг;
   - серию/комбо (`--accent-streak`);
   - шахматную семантику (оценки, стрелки, висящие фигуры, классификация ходов).
5. **Ноль Layout Shift (`CLS = 0`).** Все числа (Elo, таймеры, оценки Stockfish, глубина, счётчики ходов, комбо) используют `font-variant-numeric: tabular-nums` и фиксированную минимальную ширину контейнера. Активный ход в `MoveTree` выделяется фоном и цветом текста без изменения `font-weight`.
6. **Офлайн-надёжность.** Никаких внешних обязательных CDN для работы UI: системный стек `'Inter', system-ui` + `'Newsreader', Georgia, serif` + `'JetBrains Mono', ui-monospace` работает без сети; все иконки — локальный `lucide-react` и встроенный SVG.

---

## 2. Переключаемые палитры интерфейса (`data-palette`)

Палитра UI хранится в `UserPreferences.uiPalette?: 'obsidian' | 'arena' | 'pulse'` (дефолт `'obsidian'`) и в `localStorage['cf-ui-palette']` (применяется в `index.html` до первого рендера, без мигания).
Режим `theme: 'dark' | 'light' | 'system'` (дефолт `'dark'`) и пресет доски `boardTheme: 'walnut' | 'emerald' | 'slate'` работают независимо; при выборе палитры UI предлагается парная доска (с возможностью переключить доску отдельно).

### 2.1. Токены 3 тёмных палитр (основной режим)

| Токен CSS | `obsidian` (по умолчанию) | `arena` (Arena Slate) | `pulse` (Pulse Arena) | Назначение |
|---|---|---|---|---|
| `--bg-primary` | `#11100E` | `#0F1114` | `#0B1016` | Фон экрана |
| `--bg-surface` | `#1A1815` | `#171B20` | `#131B24` | Основные карточки, док, Bottom Sheet |
| `--bg-elevated` | `#24211C` | `#20252D` | `#1C2734` | Вторичные кнопки, строки, чипы |
| `--bg-hover` | `#2D2923` | `#282F3A` | `#243243` | Hover / active состояние |
| `--border-subtle` | `rgb(235 214 180 / 0.09)` | `rgb(255 255 255 / 0.07)` | `rgb(186 212 245 / 0.09)` | Тонкие границы карточек и разделителей |
| `--border-strong` | `rgb(235 214 180 / 0.18)` | `rgb(255 255 255 / 0.15)` | `rgb(186 212 245 / 0.18)` | Док, активные инпуты, модалки |
| `--text-primary` | `#F5EFE6` | `#F3F5F8` | `#F1F6FC` | Основной текст |
| `--text-secondary` | `#BDB3A3` | `#A9B2C1` | `#9DB0C7` | Вторичный текст, пояснения, нотация |
| `--text-muted` | `#807668` | `#6E7787` | `#66788F` | Подписи, неактивные табы |
| `--accent-primary` | `#E0A74B` | `#22C55E` | `#10B981` | Главный CTA, активный таб, прогресс |
| `--accent-primary-ink` | `#171209` | `#06180D` | `#041B13` | Текст на залитой primary-кнопке |
| `--accent-primary-soft` | `rgb(224 167 75 / 0.15)` | `rgb(34 197 94 / 0.14)` | `rgb(16 185 129 / 0.16)` | Фон активных капсул и выделений |
| `--accent-streak` | `#F08A3C` | `#F59E0B` | `#FB923C` | Серия дней, комбо, XP-бейджи |
| `--font-display` | `'Newsreader', Georgia, serif` | `'Inter', system-ui, sans-serif` | `'Inter', system-ui, sans-serif` | Заголовки лиги, уроков, легенд |
| Парная доска | `walnut` (`#E2CFB0` / `#9C7248`) | `emerald` (`#E7E9D2` / `#739552`) | `slate` (`#D9E2EC` / `#5F7A97`) | Рекомендуемый пресет доски |
| `meta[theme-color]` | `#11100E` | `#0F1114` | `#0B1016` | Цвет системной шторки PWA |

### 2.2. Светлый режим (`theme: 'light'`)

Для всех 3 палитр через `light-dark(...)` сохраняется спокойная светлая альтернатива без ослепляющего `#FFFFFF`:
- `obsidian` light: фон `#F5F1E9`, поверхность `#FDFBF7`, текст `#1B1814`, акцент `#B07418`.
- `arena` light: фон `#F2F4F2`, поверхность `#FFFFFF`, текст `#141916`, акцент `#15803D`.
- `pulse` light: фон `#F1F5F9`, поверхность `#FFFFFF`, текст `#0F172A`, акцент `#059669`.

### 2.3. Шахматная семантика (инвариантна для всех палитр)

| Сигнал | Цвет | Применение |
|---|---|---|
| `best` / `brilliant` / `solved` | `#22C55E` / `#34D399` | Стрелка лучшего хода, верное решение, точность |
| `good` / `book` | `#6CB0F5` | Теория (ECO), SRS-дебюты, информационные стрелки |
| `inaccuracy` (`?!`) | `#EAB308` | Неточность |
| `mistake` (`?`) | `#F97316` | Ошибка |
| `blunder` (`??`) / `threat` / `wrong` | `#E45D5D` | Зевок, стрелка угрозы, висящая фигура, неверный ход |

---

## 3. Навигация и компоновка

### 3.1. Мобильный (`< 1024 px` — основной сценарий)
* **Компактная верхняя полоса (`48 px` + `env(safe-area-inset-top)`):**
  - Слева: знак `♞` + название текущего экрана (`ChessForge` на «Сегодня», `Тактика`, `Анализ` и т.д.).
  - Справа: чип серии (`🔥 N`), чип тактического рейтинга (`1642`), 1 контекстная иконка (`40×40` — Импорт PGN или переключение нотации).
  - Старая горизонтальная скролл-лента на 9 разделов **полностью удаляется**.
* **Парящий капсульный нижний док (`bottom: max(10px, env(safe-area-inset-bottom))`, `left/right: 12px`, `border-radius: 22px`):**
  - 5 слотов с тач-зоной ≥ `44×48 px`: **Сегодня** (`dashboard`), **Тактика** (`tactics`), **Играть** (`play`), **Анализ** (`analyze`), **Ещё** (открывает Bottom Sheet).
  - Активный слот подсвечен мягкой капсулой `--accent-primary-soft` + `--accent-primary`.
  - Контент получает `padding-bottom: calc(86px + env(safe-area-inset-bottom))`, чтобы док никогда не перекрывал нижние кнопки.
* **Bottom Sheet «Ещё» (нативный паттерн с ручкой-индикатором, закрытие по тапу вне/Esc):**
  - Сетка 2×3: `Дебюты SRS`, `Этюды`, `Уроки`, `Досье`, `Редактор`, `Настройки`.
  - Нижняя строка в том же Sheet: **быстрый переключатель палитры в 1 тап** (`Obsidian` / `Arena` / `Pulse`) + быстрый переключатель нотации (`♘f3` / `Кf3` / `Nf3`).

### 3.2. Десктоп (`≥ 1024 px`)
* Парящий нижний док скрыт (`lg:hidden`).
* Верхняя студийная панель (`56 px`) сохраняет все 9 разделов + чипы серии/рейтинга + быстрый переключатель палитры + Настройки + «Загрузить PGN».
* Страницы с доской (`AnalyzePage`, `TacticsPage`, `PlayPage`, `OpeningsPage`, `StudiesPage`) сохраняют многоколоночную студийную раскладку, наследуя единые токены, кнопки и типографику.

---

## 4. Геймификация на честных данных

Без фейковых цифр и навязчивых модалок — всё привязано к реальному прогрессу пользователя в IndexedDB (`Dexie`).

### 4.1. Минимальное расширение данных (100% обратная совместимость)
В `TrainingProfile` добавляется опциональное поле:
```ts
dailyActivity?: Record<string, {
  tactics: number;
  openings: number;
  studies: number;
  lessons: number;
  analyzed: number;
  xp: number;
}>;
```
Ключ — локальная дата `YYYY-MM-DD`. Старые бэкапы без `dailyActivity` валидируются и импортируются без ошибок (дефолт `{}`).

### 4.2. Игровая петля на экране «Сегодня» (`DashboardPage`)
1. **Карточка Ранга и 7-дневной цепочки (Obsidian Club):**
   - Заголовок рангом по текущему индексу навыков (`Новичок → Разрядник → Кандидат → Мастер → Гроссмейстер`), индекс `N/100`, серия дней и тактический Elo.
   - 7 кругов `Пн..Вс`: закрашены дни с ненулевой активностью в `dailyActivity`, сегодняшний день подсвечен акцентом.
2. **Маршрут дня — Quest Path (Pulse Arena):**
   - Общая шкала XP дня (цель `200 XP`, прогресс-бар с `cubic-bezier(0.22, 1, 0.36, 1)`).
   - 4 конкретных шага с чекпоинтами и реальными триггерами:
     1. *Тактика / Метод Дятла* (5 задач или прогресс текущего сета, `+60 XP`).
     2. *Дебюты SRS* (закрыть `dueOpenings` или пройти 1 ветку, `+50 XP`).
     3. *Этюд или Урок дня* (пройти 1 этюд из 48 или урок из 24, `+50 XP`).
     4. *Анализ или спарринг* (разобрать партию SF19 или отработать анти-дебют, `+40 XP`).
   - Одна главная тактильная кнопка `cf-btn-primary` внизу маршрута: **«Продолжить шаг N»**.
3. **Горизонтальный свайп-рейл модулей + компактный блок «Радар навыков и последние партии»** — ниже маршрута дня, без вложенных рамок.

### 4.3. Тактильный фидбэк на экране «Тактика» (`TacticsPage`)
* Над доской: единая полоса **прогресс раунда (10 задач или текущий цикл Дятла) + комбо-пилюля `×N комбо` (с короткой пружинистой анимацией `scale(1.16)` при росте) + Elo задачи**.
* Сразу **под доской** (внутри первого экрана `390×844`):
  - **Живой баннер статуса** (решение / `+14 Elo` / ошибка / подсказка) — всегда виден без скролла!
  - **1 ряд крупных кнопок ≥ `44 px`:** во время решения `[Подсказка | Решение | В Анализ]`; после решения `[Повторить | Следующая →]` (кнопка «Следующая →» занимает 60% ширины прямо под большим пальцем).
* Выбор режима (`Адаптив / Ошибки SRS / Метод Дятла`) и фильтры мотивов — компактный сегмент над полосой или в Bottom Sheet настроек режима, не отъедающий высоту доски.

### 4.4. Мобильный «Анализ PGN» (`AnalyzePage`)
* Над доской: **однострочная горизонтально прокручиваемая лента ходов** (с автоскроллом к текущему полуходу и цветовыми метками `! / ? / ??`).
* Центр: узкий `EvalBar` (`16 px` на мобильном) + доска на оставшуюся ширину.
* Под доской: **компактная строка Stockfish 19** (оценка + лучшая линия PV + название ECO/объяснение хода) + **1 ряд из 4 кнопок ≥ `44 px`:** `[◀ | ▶ | Слои | Ещё/В задачи]`.
* Кнопка **«Слои»** открывает Bottom Sheet со всеми 6 переключателями (`Лучший ход`, `Угроза`, `Висящие`, `Контроль`, `Шкала`, `Звук`) + кнопками `Поворот / FEN / PGN / Анализ партии`. Полное дерево `MoveTree`, `EvalChart` и список партий доступны ниже по скроллу.

---

## 5. План внедрения по волнам (Этап 3)

| Волна | Затрагиваемые файлы | Что меняется | Проверка |
|---|---|---|---|
| **Волна 1: Ядро тем и оболочка** | `index.html`, `src/types/chess.ts`, `src/types/training.ts`, `src/utils/theme.ts`, `src/storage/db.ts`, `src/index.css`, `tailwind.config.js`, `src/App.tsx`, `src/components/BottomSheet.tsx` (новый), `src/components/ModalDialog.tsx` | 3 палитры (`obsidian/arena/pulse`) + `light-dark`, тактильные кнопки (`>=44px`), парящий нижний док + Bottom Sheet «Ещё» на мобильном, быстрый переключатель палитры, `dailyActivity` в `TrainingProfile` (обратно совместимо с бэкапами). | `npm.cmd run build` + `npm.cmd test` + скриншот `390×844` и `1440×900` |
| **Волна 2: Главная и геймификация** | `src/training/dailyQuest.ts` (новый), `src/pages/DashboardPage.tsx`, `src/pages/SettingsPage.tsx` | Карточка Лиги + 7-дневная цепочка + Quest Path (маршрут дня с XP) на `DashboardPage`; визуальный выбор 3 палитр + 3 пресетов доски в `SettingsPage`; удаление AI-слопа. | `npm.cmd run build` + `npm.cmd test` (unit-тесты `dailyQuest` + бэкап round-trip) |
| **Волна 3: Доска, Тактика и Анализ** | `src/pages/TacticsPage.tsx`, `src/pages/AnalyzePage.tsx`, `src/components/EvalBar.tsx`, `src/components/MoveTree.tsx`, `src/components/InteractiveBoard.tsx` | Мобильный «один экран без скролла» для `TacticsPage` (прогресс-бар, комбо, баннер фидбэка под доской, 44px кнопки) и `AnalyzePage` (лента ходов, компактный SF19, Bottom Sheet «Слои»); `tabular-nums` и `CLS = 0`; запись XP в `dailyActivity`. | `npm.cmd run build` + `npm.cmd test` + live проверка `390×844` и `1440×900` |
| **Волна 4: Остальные 6 экранов и полировка** | `src/pages/PlayPage.tsx`, `src/pages/OpeningsPage.tsx`, `src/pages/StudiesPage.tsx`, `src/pages/LessonsPage.tsx`, `src/pages/ScoutingPage.tsx`, `src/pages/BoardEditorPage.tsx`, `src/components/AntiOpeningDrill.tsx`, `src/components/LlmCoachPanel.tsx`, `src/components/ImportModal.tsx` | Единые кнопки `>=44px`, отступы под парящий док, приведение карточек к `deslop-ui`, запись XP при завершении веток/этюдов/уроков, финальный SW-билд и полный e2e аудит `390×844` + `1440×900`. | `npm.cmd run build`, `npm.cmd test`, `npm.cmd run validate:content`, визуальный чеклист `deslop-ui` |

---

## 6. Критерии приёмки (Definition of Done)
- `npm.cmd run build` — 0 ошибок TypeScript и Vite.
- `npm.cmd test` — 100% зелёных unit-тестов (включая новые тесты на `dailyQuest`, `uiPalette` и обратную совместимость JSON-бэкапов).
- `npm.cmd run validate:content` — 0 ошибок валидации контента.
- Скриншоты и live-проверка всех 3 палитр (`obsidian`, `arena`, `pulse`) на `390×844` и `1440×900`: ноль горизонтального скролла, ноль обрезанных кнопок, `CLS = 0`, рабочие Bottom Sheet «Ещё» и «Слои».
- Синхронизация чистых исходников и `dist/` в облако Google Drive (по правилам `AGENTS.md`, без `node_modules`).
