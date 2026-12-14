/* Screens for the work manual: task cards, the "오늘" screen (month calendar + upcoming events).
   All text goes through textContent (no HTML injection). */
import { el, appendHighlighted, cardDetail, pageDetail, tintGroup } from "./render.js";
import { todoSection } from "./todo-view.js";
import { syncPanel } from "./sync-view.js";
import { loadEvents, saveEvents, personalEventsOn, monthEventMap, buildEvent, DEFAULT_COLOR } from "./event-store.js";
import { personalEventRow, personalEventEditor } from "./event-view.js";
import { applyEdit, applyDelete } from "./event-repeat.js";
import { findTask, findDocByFile, findPage } from "./work-data.js";
import {
  buildTodayModel, formatDate, ruleLabel, monthGrid, monthDotDays,
  pointEventsOn, periodEventsOn, isSameDay, periodEnd, startOfDay, parseISODate, toISO,
} from "./schedule.js";

const SUNDAY_COLUMN = 0;                 // 달력에서 일요일 칸의 번호
const WEEKDAY_HEADERS = ["일", "월", "화", "수", "목", "금", "토"];
const MAX_BARS_PER_DAY = 2;              // 달력 한 칸에 보여 줄 내 일정 색 막대 수 (넘으면 +N)
// 오늘 탭 묶음마다 정해 둔 무지개색 번호 (어떤 묶음이 없어도 색은 그대로 유지됨)
const TODAY_GROUP_WEEK = 0;
const TODAY_GROUP_MONTH = 1;
const TODAY_GROUP_ANYTIME = 2;
const TODAY_GROUP_PERIOD = 3;
const SAMPLE_BADGE_TEXT = "예시";
const FOLD_MIN_CHARS = 200;              // 이 글자 수를 넘는 항목만 접어서 보여 줌 (fold_long 카드에 한해)
const FOLD_PREVIEW_CHARS = 150;          // 접었을 때 보여 줄 앞부분 글자 수
const FOLD_LINE_JOINER = " / ";          // 원문 줄바꿈을 이은 구분자 (가능하면 이 위치에서 자름)
const FOLD_OPEN_LABEL = "전체 보기";
const FOLD_CLOSE_LABEL = "접기";
const DEFAULT_TASK_NOTE = "업무 매뉴얼을 정리한 참고용이에요. 금액·기준은 해마다 바뀔 수 있으니 기준일을 보고, 최신 공문과 담당자 안내로 확인하세요.";

// ---- 카드 이름이 글 속에 나오면 눌러서 그 카드로 가는 링크 ----
// 글 속의 '카드 제목' (따옴표) 또는 (OO 카드) 를 찾아, 제목이 겹치는 업무 카드가 딱 하나면 링크로 바꾼다.
const REF_MIN_WORD_LENGTH = 2;           // 낱말 맞추기에서 쓰는 낱말의 최소 글자 수
const REF_MIN_WORD_COUNT = 2;            // 낱말이 이 개수 이상 있어야 낱말 맞추기를 함
const REF_MIN_KEY_LENGTH = 3;            // 이보다 짧은 이름은 엉뚱한 카드에 걸리기 쉬워 링크하지 않음
const REF_PATTERN = /'([^'\n]{2,60})'|‘([^’\n]{2,60})’|\(([^()'‘’\n]{2,30}) 카드\)/g;
let refStore = null;                     // 링크할 카드를 찾을 자료 (main.js가 시작할 때 넣음)
let refIndex = null;                     // 카드 제목을 비교하기 쉬운 형태로 바꿔 둔 목록

/** 제목 비교용: 공백·기호·앞뒤 꼬리표([케이스], (12/11 노트))를 뗀다. */
function refKey(text) {
  return text.replace(/^\[[^\]]*\]\s*/, "").replace(/\([^)]*노트\)\s*$/, "").replace(/[\s·,.:;()'‘’"“”\-]/g, "");
}

/** main.js가 자료를 읽은 뒤 한 번 부른다. */
export function setRefStore(store) {
  refStore = store;
  refIndex = store.work.tasks.map((task) => ({ task, key: refKey(task.title) }));
}

/** 글 속 이름에 해당하는 업무 카드를 찾는다. 하나로 정해지지 않으면 null. */
export function findTaskByRef(name) {
  if (!refIndex) return null;
  const key = refKey(name);
  if (key.length < REF_MIN_KEY_LENGTH) return null;
  const contains = refIndex.filter((entry) => entry.key.includes(key));
  if (contains.length === 1) return contains[0].task;
  const exact = contains.filter((entry) => entry.key === key);
  if (exact.length === 1) return exact[0].task;
  const starts = contains.filter((entry) => entry.key.startsWith(key));
  if (starts.length === 1) return starts[0].task;
  if (contains.length > 1) return null;
  // 제목을 줄여 쓴 경우: 이름의 낱말(2글자 이상)이 모두 제목 안에 있으면 그 카드로 본다
  const words = name.split(/[\s,·]+/).map(refKey).filter((word) => word.length >= REF_MIN_WORD_LENGTH);
  if (words.length < REF_MIN_WORD_COUNT) return null;
  const byWords = refIndex.filter((entry) => words.every((word) => entry.key.includes(word)));
  return byWords.length === 1 ? byWords[0].task : null;
}

/** 카드 링크 버튼: 누르면 그 자리에서 카드가 열리고 "돌아가기"로 되돌아온다. */
function refButton(task, label, regex) {
  const button = el("button", "ref-link");
  button.type = "button";
  button.title = `${task.title} 카드 열기`;
  appendHighlighted(button, label, regex);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const box = button.closest(".detail-body");
    if (box) showLinked(box, taskDetail(task, refStore));
  });
  return button;
}

/** 글을 넣되, 카드 이름이 있으면 링크로 바꾼다. 검색어 강조는 그대로 유지. */
export function appendLinked(parent, text, regex) {
  let last = 0;
  for (const match of text.matchAll(REF_PATTERN)) {
    const name = match[1] || match[2] || match[3];
    const task = findTaskByRef(name);
    if (!task) continue;
    const start = match.index + match[0].indexOf(name);
    if (start > last) appendHighlighted(parent, text.slice(last, start), regex);
    parent.append(refButton(task, name, regex));
    last = start + name.length;
  }
  if (last < text.length) appendHighlighted(parent, text.slice(last), regex);
}

/** Create an element whose text can be highlighted for search matches (and card names become links). */
export function textElement(tag, className, text, regex) {
  const node = el(tag, className);
  appendLinked(node, text, regex);
  return node;
}

/** Front part of a long text: cut at the last line separator inside the limit, else at the limit. */
export function foldPreview(text) {
  const head = text.slice(0, FOLD_PREVIEW_CHARS);
  const cut = head.lastIndexOf(FOLD_LINE_JOINER);
  return `${(cut > 0 ? head.slice(0, cut) : head).trimEnd()} …`;
}

/** A list item whose long text is folded to its front part; the button opens/closes it in place.
    A search match inside the hidden part opens it right away so the match is visible. */
function foldableItem(text, regex) {
  const item = el("li", "");
  if (text.length <= FOLD_MIN_CHARS) {
    appendLinked(item, text, regex);
    return item;
  }
  const preview = textElement("span", "fold-text", foldPreview(text), regex);
  const full = textElement("span", "fold-text", text, regex);
  const toggle = el("button", "fold-toggle", FOLD_OPEN_LABEL);
  toggle.type = "button";
  const setOpen = (open) => {
    preview.hidden = open;
    full.hidden = !open;
    toggle.textContent = open ? FOLD_CLOSE_LABEL : FOLD_OPEN_LABEL;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => setOpen(full.hidden));
  const matchesSearch = regex ? new RegExp(regex.source, regex.flags.replace("g", "")).test(text) : false;
  setOpen(matchesSearch);
  item.append(preview, full, " ", toggle);
  return item;
}

/** Small "예시" badge shown on sample data. */
function sampleBadge() {
  return el("span", "badge status-pending", SAMPLE_BADGE_TEXT);
}

/** Replace a detail with a linked one (term card, law article, task card) and a back button. */
export function showLinked(box, linkedNode) {
  const wrapper = el("div", "linked");
  // 이미 연결 화면 안에서 또 연결로 들어가면, 바깥쪽 돌아가기 버튼은 잠시 숨겨서 버튼이 겹쳐 보이지 않게 함
  const parent = box.closest(".linked");
  if (parent) parent.classList.add("has-child");
  const back = el("button", "btn back", "← 돌아가기");
  back.type = "button";
  back.addEventListener("click", () => {
    wrapper.replaceWith(box);
    if (parent) parent.classList.remove("has-child");
    box.scrollIntoView({ block: "start", behavior: "smooth" });
  });
  wrapper.append(back, linkedNode);
  box.replaceWith(wrapper);
  wrapper.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** "D-3" / "오늘" label. */
function dayLabel(offset) {
  return offset === 0 ? "오늘" : `D-${offset}`;
}

/** Row shown in lists for a task card. */
export function taskRow(task, showCategory = true) {
  const row = el("span", "row-main");
  row.append(el("span", "row-title", task.title));
  // 카테고리별로 묶여 배경색이 다른 목록에서는 칩을 생략 (스크롤 줄이기)
  if (showCategory) row.append(el("span", "chip", task.category));
  if (task.sample) row.append(sampleBadge());
  return row;
}

/** Buttons that jump to the term cards and law articles linked from a task card. */
export function linkedChips(task, store, box) {
  const chips = el("div", "related");
  const hint = el("p", "note");
  for (const id of task.terms || []) {
    const card = store.cards.find((c) => c.id === id);
    if (!card) continue;
    const button = el("button", "related-chip", `용어 · ${card.term}`);
    button.type = "button";
    button.addEventListener("click", () => showLinked(box, cardDetail(card, store.manifest.docs, null, store.cards)));
    chips.append(button);
  }
  for (const law of task.laws || []) {
    const doc = findDocByFile(store.manifest.docs, law.doc);
    if (!doc) continue;
    const button = el("button", "related-chip", `법령 · ${doc.title} ${law.label}`);
    button.type = "button";
    button.addEventListener("click", () => {
      const page = findPage(store, doc, law.label);
      // 법령 본문은 백그라운드에서 불러오므로 아직 안 왔으면 안내만 보여 줌
      if (!page) {
        hint.textContent = "법령 자료를 불러오는 중이에요. 잠시 후 다시 눌러 주세요.";
        return;
      }
      showLinked(box, pageDetail({ doc, page }, null));
    });
    chips.append(button);
  }
  return chips.children.length > 0 ? [chips, hint] : [];
}

/** Detail view of a task card. */
export function taskDetail(task, store, regex = null) {
  const box = el("div", "detail-body");
  box.append(el("h2", "", task.title));
  const meta = el("div", "meta");
  meta.append(el("span", "chip", task.category));
  if (task.sample) meta.append(sampleBadge());
  meta.append(el("span", "meta-date", `기준일 ${task.basis_date}`));
  box.append(meta);

  if (task.when) {
    box.append(el("h3", "", "언제"));
    box.append(textElement("p", "gloss", task.when, regex));
  }
  // steps_title: 순서가 아닌 비교·정리 카드는 제목을 바꿔 쓸 수 있음 (기본값 "하는 순서")
  box.append(el("h3", "", task.steps_title || "하는 순서"));
  const steps = el("ol", "steps");
  // fold_long: 공공데이터 카드처럼 항목이 긴 카드는 긴 항목을 접어서 보여 줌 (업무 매뉴얼 카드는 그대로)
  // 카드 글 앞에 "1. " 같은 번호가 이미 있으면 떼어 낸다 (목록이 번호를 붙이므로 "1. 1." 로 겹침 방지)
  task.steps.map((step) => step.replace(/^\d+[.)]\s+/, "")).forEach((step) => steps.append(task.fold_long ? foldableItem(step, regex) : textElement("li", "", step, regex)));
  box.append(steps);

  if ((task.menu_paths || []).length > 0) {
    box.append(el("h3", "", "메뉴 경로"));
    const paths = el("ul", "plain-list");
    task.menu_paths.forEach((path) => paths.append(textElement("li", "", path, regex)));
    box.append(paths);
  }
  if ((task.cautions || []).length > 0) {
    box.append(el("h3", "", "헷갈리는 점"));
    const cautions = el("ul", "plain-list");
    task.cautions.forEach((text) => cautions.append(textElement("li", "", text, regex)));
    box.append(cautions);
  }
  // 각주: 앱 안에 따로 설명할 카드가 없는 말은 카드 아래쪽에 작은 글씨로 풀이를 붙인다
  if ((task.footnotes || []).length > 0) {
    const notes = el("div", "footnotes");
    task.footnotes.forEach((entry) => notes.append(textElement("p", "footnote", `※ ${entry.term}: ${entry.text}`, regex)));
    box.append(notes);
  }
  const linked = linkedChips(task, store, box);
  if (linked.length > 0) {
    box.append(el("h3", "", "같이 볼 용어·법령"), ...linked);
  }
  box.append(el("p", "source", `출처: ${task.source || "업무 매뉴얼"}`));
  // task.note: 카드마다 안내문을 따로 지정할 수 있음 (없으면 업무 매뉴얼용 기본 안내문)
  box.append(el("p", "note", task.note || DEFAULT_TASK_NOTE));
  return box;
}

/** Detail view of a schedule event. */
function eventDetail(event, store) {
  const box = el("div", "detail-body");
  box.append(el("h2", "", event.title));
  const meta = el("div", "meta");
  meta.append(el("span", "chip", ruleLabel(event.rule)));
  if (event.sample) meta.append(sampleBadge());
  box.append(meta);
  if (event.prep) {
    box.append(el("h3", "", "미리 준비할 것"));
    box.append(el("p", "gloss", event.prep));
  }
  if (event.note) {
    box.append(el("h3", "", "참고"));
    box.append(el("p", "gloss", event.note));
  }
  const task = event.task ? findTask(store.work.tasks, event.task) : null;
  if (task) {
    const open = el("button", "btn", "업무 카드 보기 →");
    open.type = "button";
    open.addEventListener("click", () => showLinked(box, taskDetail(task, store)));
    box.append(open);
  }
  return box;
}

/** Row for a schedule event; `label` is a small chip (date, D-day, period end ...). */
function eventRow(event, label, accent) {
  const row = el("span", "row-main");
  if (label) row.append(el("span", accent ? "chip dday" : "chip", label));
  row.append(el("span", "row-title", event.title));
  if (event.sample) row.append(sampleBadge());
  return row;
}

/** Append a titled list of items to a container. */
function appendSection(root, title, items, hueIndex = null) {
  const heading = el("h2", "section-title", title);
  if (hueIndex !== null) tintGroup(hueIndex, heading, items);
  root.append(heading);
  const list = el("ul", "list");
  items.forEach((item) => list.append(item));
  root.append(list);
}

/** The "오늘" screen: the month calendar on top (opens on today), then prep reminders, next 7 days,
    rest of the month and running periods. Today's own events are shown by the calendar's day list. */
export function homeView(store, today, makeItem, closeOpen) {
  const root = el("div", "today-view");
  // 달력: 앱을 켜면 맨 위에 보이고, 날짜를 누르면 바로 아래에 그날 목록이 나옴
  root.append(calendarView(store, today, makeItem, closeOpen));
  const events = store.work.events;
  if (events.length === 0) {
    root.append(syncPanel());
    return root;
  }
  const model = buildTodayModel(events, today);
  const open = (event) => () => eventDetail(event, store);

  if (model.prep.length > 0) {
    const prepBox = el("div", "prep-box");
    prepBox.append(el("h3", "", "미리 준비하세요"));
    const list = el("ul", "list");
    model.prep.forEach(({ event, date, offset }) => {
      list.append(makeItem(eventRow(event, `${dayLabel(offset)} · ${formatDate(date)}`, true), open(event)));
    });
    prepBox.append(list);
    root.append(prepBox);
  }

  const dated = (entries) => entries.map(({ event, date }) => makeItem(eventRow(event, formatDate(date)), open(event)));
  if (model.week.length > 0) appendSection(root, "앞으로 7일", dated(model.week), TODAY_GROUP_WEEK);
  if (model.month.length > 0) appendSection(root, "이번 달 남은 일", dated(model.month), TODAY_GROUP_MONTH);
  if (model.anytime.length > 0) {
    appendSection(root, "이번 달 안에 하면 되는 일", model.anytime.map(({ event }) => makeItem(eventRow(event, "이번 달 중"), open(event))), TODAY_GROUP_ANYTIME);
  }
  if (model.periods.length > 0) {
    appendSection(root, "진행 중인 기간", model.periods.map(({ event, end }) => makeItem(eventRow(event, `~ ${formatDate(end)}`), open(event))), TODAY_GROUP_PERIOD);
  }
  root.append(el("p", "note", "일정은 업무 매뉴얼을 정리한 참고용이에요. 정확한 날짜는 공문과 담당자 안내를 확인하세요."));
  root.append(syncPanel());
  return root;
}

/** The month calendar: dots on days with events; tapping a day lists its events right below. */
function calendarView(store, today, makeItem, closeOpen) {
  const root = el("div", "calendar-view");
  const events = store.work.events;
  const state = { year: today.getFullYear(), month: today.getMonth() + 1, selected: startOfDay(today) };
  const holder = el("div");
  root.append(holder);
  let personal = loadEvents();             // 내 일정 (이 폰에만 저장)

  /** Jump to a date: show its month and select it. */
  function goToDate(date) {
    state.year = date.getFullYear();
    state.month = date.getMonth() + 1;
    state.selected = startOfDay(date);
  }

  /** Save the form values of `original` (shown on the selected day); the calendar then shows the new date. */
  function saveEntry(original, entry, scope) {
    const next = applyEdit(personal, original, entry, toISO(state.selected), scope);
    if (!saveEvents(next)) return false;
    personal = next;
    goToDate(parseISODate(entry.rule.type === "date" ? entry.rule.date : entry.rule.start));
    draw();
    return true;
  }

  /** Delete `original` (for a repeating entry: only the selected day, or this day and all later ones). */
  function deleteEntry(original, scope) {
    const next = applyDelete(personal, original, toISO(state.selected), scope);
    if (!saveEvents(next)) return false;
    personal = next;
    draw();
    return true;
  }

  /** Callbacks the editor of one entry uses. */
  function handlersFor(original) {
    return { onSave: (entry, scope) => saveEntry(original, entry, scope), onDelete: (scope) => deleteEntry(original, scope), onCancel: () => draw() };
  }

  /** Move to another month and select a sensible day in it. */
  function moveMonth(step) {
    const moved = new Date(state.year, state.month - 1 + step, 1);
    state.year = moved.getFullYear();
    state.month = moved.getMonth() + 1;
    state.selected = isSameDay(new Date(today.getFullYear(), today.getMonth(), 1), moved) ? startOfDay(today) : moved;
    draw();
  }

  /** Header with the month title and previous/next/today buttons. */
  function header() {
    const head = el("div", "cal-head");
    const prev = el("button", "cal-nav", "‹");
    prev.type = "button";
    prev.setAttribute("aria-label", "이전 달");
    prev.addEventListener("click", () => moveMonth(-1));
    const next = el("button", "cal-nav", "›");
    next.type = "button";
    next.setAttribute("aria-label", "다음 달");
    next.addEventListener("click", () => moveMonth(1));
    const goToday = el("button", "link-btn", "오늘");
    goToday.type = "button";
    goToday.addEventListener("click", () => {
      state.year = today.getFullYear();
      state.month = today.getMonth() + 1;
      state.selected = startOfDay(today);
      draw();
    });
    head.append(prev, el("strong", "cal-title", `${state.year}년 ${state.month}월`), next, goToday);
    return head;
  }

  /** Colored bars (background color = the entry's color) shown inside a day cell. */
  function eventBars(entries) {
    const bars = el("span", "bars");
    entries.slice(0, MAX_BARS_PER_DAY).forEach((entry) => bars.append(el("span", `bar ev-${entry.color}`, entry.title)));
    if (entries.length > MAX_BARS_PER_DAY) bars.append(el("span", "bar-more", `+${entries.length - MAX_BARS_PER_DAY}`));
    return bars;
  }

  /** The weekday header row plus one button per day. */
  function grid() {
    const dots = monthDotDays(events, state.year, state.month);
    const myEvents = monthEventMap(personal, state.year, state.month);
    const table = el("div", "cal-grid");
    WEEKDAY_HEADERS.forEach((name, column) => table.append(el("span", column === SUNDAY_COLUMN ? "cal-wd sun" : "cal-wd", name)));
    for (const week of monthGrid(state.year, state.month)) {
      week.forEach((date, column) => {
        if (!date) {
          table.append(el("span", "day-empty"));
          return;
        }
        const classes = ["day"];
        if (column === SUNDAY_COLUMN) classes.push("sun");
        if (isSameDay(date, today)) classes.push("today");
        if (isSameDay(date, state.selected)) classes.push("selected");
        const mine = myEvents.get(date.getDate()) || [];
        const button = el("button", classes.join(" "));
        button.type = "button";
        button.append(el("span", "day-num", String(date.getDate())));
        const hasAny = dots.has(date.getDate()) || mine.length > 0;
        button.setAttribute("aria-label", `${state.month}월 ${date.getDate()}일${hasAny ? ", 일정 있음" : ""}`);
        if (dots.has(date.getDate())) button.append(el("span", "dot"));
        if (mine.length > 0) button.append(eventBars(mine));
        button.addEventListener("click", () => {
          state.selected = date;
          draw();
        });
        table.append(button);
      });
    }
    return table;
  }

  /** The selected day: its events (mine first), an "add" button, and (for today only) the to-do list. */
  function dayList() {
    const box = el("div", "day-list");
    box.append(el("h2", "section-title", isSameDay(state.selected, today) ? `${formatDate(state.selected)} · 오늘` : formatDate(state.selected)));
    box.append(el("h3", "day-sub", "일정"));
    const mine = personalEventsOn(personal, state.selected);
    const points = pointEventsOn(events, state.selected);
    const periods = periodEventsOn(events, state.selected);
    if (mine.length + points.length + periods.length === 0) box.append(el("p", "note", "이 날은 일정이 없어요"));
    const list = el("ul", "list");
    mine.forEach((entry) => list.append(makeItem(personalEventRow(entry), () => personalEventEditor(entry, false, handlersFor(entry), toISO(state.selected)))));
    points.forEach((event) => list.append(makeItem(eventRow(event, ruleLabel(event.rule)), () => eventDetail(event, store))));
    periods.forEach((event) => {
      const end = periodEnd(event.rule, state.selected);
      list.append(makeItem(eventRow(event, `~ ${formatDate(end)}`), () => eventDetail(event, store)));
    });
    box.append(list);
    box.append(addEntryButton(list));
    // 할일은 날짜가 없는 "지금 해야 할 일"이라 오늘을 선택했을 때만 보여 줌
    if (isSameDay(state.selected, today)) box.append(todoSection());
    return box;
  }

  /** "+ 일정 추가": opens an empty editor at the top of the list (nothing is stored until "저장"). */
  function addEntryButton(list) {
    const button = el("button", "btn add-event", "+ 일정 추가");
    button.type = "button";
    button.addEventListener("click", () => {
      const draft = buildEvent({ id: "", title: "새 일정", date: toISO(state.selected), time: "", note: "", color: DEFAULT_COLOR });
      draft.title = "";
      const row = el("span", "row-main");
      row.append(el("span", "row-title", "새 일정"));
      const item = makeItem(row, () => personalEventEditor(draft, true, handlersFor(draft), toISO(state.selected)));
      list.prepend(item);
      item.querySelector("button.row").click();
    });
    return button;
  }

  /** Redraw everything (called after any change of month or selected day). */
  function draw() {
    closeOpen();
    holder.replaceChildren(header(), grid(), dayList());
  }

  draw();
  return root;
}

/** The task list screen, grouped by category. */
export function tasksView(store, makeItem) {
  const root = el("div", "tasks-view");
  const tasks = store.work.tasks;
  if (tasks.length === 0) {
    root.append(el("p", "empty", "업무 카드가 없어요"));
    return root;
  }
  const groups = new Map();
  tasks.forEach((task) => {
    if (!groups.has(task.category)) groups.set(task.category, []);
    groups.get(task.category).push(task);
  });
  [...groups.keys()].sort((a, b) => a.localeCompare(b, "ko")).forEach((category, index) => {
    const items = groups.get(category)
      .sort((a, b) => a.title.localeCompare(b.title, "ko"))
      .map((task) => makeItem(taskRow(task, false), () => taskDetail(task, store)));
    appendSection(root, category, items, index);
  });
  return root;
}
