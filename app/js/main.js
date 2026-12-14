/* App entry: wires the search box, tabs, result lists, detail view and document panel. */
import { loadStore, loadAllPages } from "./data.js";
import { searchCards, searchPages, tokenize } from "./search.js";
import { el, cardRow, pageRow, cardDetail, pageDetail, docsPanel, buildHighlightRegex, tintGroup } from "./render.js";
import { createOpenList } from "./openlist.js";
import { toSearchShapes, toCallSearchShapes } from "./work-data.js";
import { taskRow, taskDetail, homeView, tasksView, setRefStore } from "./work-render.js";
import { callRow, callDetail, caseDetail, callsView } from "./call-render.js";
import { practiceView } from "./practice.js";
import { startSync, connectFromLink, onSyncPulled } from "./sync.js";

const WIDE_QUERY = "(min-width: 900px)";
const PAGE_BATCH = 20;          // page hits shown per "more" click
const SEARCH_DELAY_MS = 120;    // debounce for typing
// 검색창 아래에 보이는 탭 목록: 앱을 처음 열면 맨 앞의 "오늘"(달력 포함)이 보임
const TABS = [
  { id: "today", label: "오늘" },
  { id: "calls", label: "전화" },
  { id: "tasks", label: "업무" },
  { id: "terms", label: "용어" },
];
const DEFAULT_TAB = TABS[0].id;

const store = await loadStore();
setRefStore(store);
const wide = window.matchMedia(WIDE_QUERY);
const input = document.getElementById("q");
const clearButton = document.getElementById("clearBtn");
const statusLine = document.getElementById("status");
const results = document.getElementById("results");
const detailPane = document.getElementById("detailPane");
const docsButton = document.getElementById("docsBtn");
const docsView = document.getElementById("docsView");
const mainView = document.getElementById("mainView");
const footerInfo = document.getElementById("footerInfo");
const tabBar = document.getElementById("tabs");
const searchHint = document.getElementById("searchHint");
// 검색 중에는 어느 탭에도 선택 표시가 없으므로, 그 이유를 탭 줄 바로 아래에 알려 줌
const SEARCH_HINT_TEXT = "검색 중 · 모든 탭에서 찾은 결과예요. 탭을 누르면 그 탭으로 돌아가요";

// 목록 항목을 "그 자리에서 열고 다른 건 닫는" 공통 기능 (모든 탭이 같이 씀)
const { makeItem, closeOpen } = createOpenList(detailPane, wide);
// 업무 카드를 기존 검색 엔진이 이해하는 모양으로 한 번만 변환해 둠
const taskShapes = toSearchShapes(store.work.tasks);
const callShapes = toCallSearchShapes(store.work.calls);

let activeTab = DEFAULT_TAB;
let current = { tokens: [], regex: null, callMatches: [], taskMatches: [], cardMatches: [], pageResult: { hits: [], total: 0 }, shownPages: PAGE_BATCH };

/** Render the list of page hits (with a "more" button). */
function renderPageHits(list, moreHolder) {
  const { hits } = current.pageResult;
  list.replaceChildren();
  hits.slice(0, current.shownPages).forEach((hit) => {
    list.append(makeItem(pageRow(hit, current.tokens, current.regex), () => pageDetail(hit, current.regex)));
  });
  moreHolder.replaceChildren();
  if (current.shownPages < hits.length) {
    const more = el("button", "btn more", "더 보기");
    more.type = "button";
    more.addEventListener("click", () => {
      current.shownPages += PAGE_BATCH;
      renderPageHits(list, moreHolder);
    });
    moreHolder.append(more);
  }
}

/** "용어" tab: list every card, or the empty state. */
function renderTerms() {
  if (store.cards.length === 0 && store.manifest.docs.length === 0) {
    results.append(el("p", "empty", "자료가 없어요"));
    return;
  }
  statusLine.textContent = store.manifest.docs.length > 0
    ? `문서 ${store.manifest.docs.length}개 · 용어 카드 ${store.cards.length}개 — 단어를 입력하면 모두 함께 찾아요`
    : "";
  if (store.cards.length === 0) return;
  results.append(el("h2", "section-title", "용어 카드"));
  // 제도(system)별로 묶고, 묶음마다 배경색을 다르게
  const bySystem = new Map();
  store.cards.forEach((card) => {
    if (!bySystem.has(card.system)) bySystem.set(card.system, []);
    bySystem.get(card.system).push(card);
  });
  [...bySystem.keys()].sort((a, b) => a.localeCompare(b, "ko")).forEach((system, index) => {
    const heading = el("h3", "group-title", system);
    const list = el("ul", "list");
    const items = bySystem.get(system)
      .sort((a, b) => a.term.localeCompare(b.term, "ko"))
      .map((card) => makeItem(cardRow(card, false), () => cardDetail(card, store.manifest.docs, null, store.cards)));
    items.forEach((item) => list.append(item));
    tintGroup(index, heading, items);
    results.append(heading, list);
  });
}

/** Draw the screen of one tab (called when no search text is typed). */
function renderTab(tabId) {
  closeOpen();
  activeTab = tabId;
  results.replaceChildren();
  statusLine.textContent = "";
  tabBar.classList.remove("searching");
  searchHint.hidden = true;
  tabBar.querySelectorAll(".tab").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.tab === tabId)));
  const today = new Date();
  if (tabId === "today") results.append(homeView(store, today, makeItem, closeOpen));
  else if (tabId === "calls") renderCalls();
  else if (tabId === "tasks") results.append(tasksView(store, makeItem));
  else if (tabId === "terms") renderTerms();
}

/** "전화" tab: call list, or the practice mode when the practice button was pressed. */
function renderCalls() {
  results.replaceChildren();
  results.append(callsView(store, makeItem, () => {
    closeOpen();
    results.replaceChildren(practiceView(store, renderCalls));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
}

/** Run a search for the current input value and draw the results. */
function runSearch() {
  closeOpen();
  const query = input.value;
  clearButton.hidden = query.length === 0;
  const tokens = tokenize(query);
  if (tokens.length === 0) {
    renderTab(activeTab);
    return;
  }
  current = {
    tokens, regex: buildHighlightRegex(tokens),
    callMatches: searchCards(callShapes, query).map((shape) => shape.ref),
    taskMatches: searchCards(taskShapes, query).map((shape) => shape.ref),
    cardMatches: searchCards(store.cards, query),
    pageResult: searchPages(store, query), shownPages: PAGE_BATCH,
  };
  results.replaceChildren();
  tabBar.classList.add("searching");
  searchHint.textContent = SEARCH_HINT_TEXT;
  searchHint.hidden = false;
  const loading = store.loadedDocs < store.manifest.docs.length;
  const total = current.callMatches.length + current.taskMatches.length + current.cardMatches.length + current.pageResult.total;
  statusLine.textContent = `전화 응대 ${current.callMatches.length}건 · 업무 카드 ${current.taskMatches.length}건 · 용어 카드 ${current.cardMatches.length}건 · 문서 ${current.pageResult.total}쪽${loading ? " (자료 불러오는 중…)" : ""}`;
  if (total === 0) {
    results.append(el("p", "empty", loading ? "자료를 불러오는 중이에요. 잠시 후 다시 확인하세요" : "찾는 내용이 없어요. 다른 단어로 검색해 보세요"));
    return;
  }
  if (current.callMatches.length > 0) {
    results.append(el("h2", "section-title", "전화 응대"));
    const callList = el("ul", "list");
    current.callMatches.forEach((ref) => {
      const detail = ref.kind === "case" ? () => caseDetail(ref.item, store, current.regex) : () => callDetail(ref.item, store, current.regex);
      callList.append(makeItem(callRow(ref), detail));
    });
    results.append(callList);
  }
  if (current.taskMatches.length > 0) {
    results.append(el("h2", "section-title", "업무 카드"));
    const taskList = el("ul", "list");
    current.taskMatches.forEach((task) => {
      taskList.append(makeItem(taskRow(task), () => taskDetail(task, store, current.regex)));
    });
    results.append(taskList);
  }
  if (current.cardMatches.length > 0) {
    results.append(el("h2", "section-title", "용어 카드"));
    const cardList = el("ul", "list");
    current.cardMatches.forEach((card) => {
      cardList.append(makeItem(cardRow(card), () => cardDetail(card, store.manifest.docs, current.regex, store.cards)));
    });
    results.append(cardList);
  }
  if (current.pageResult.total > 0) {
    results.append(el("h2", "section-title", "문서 속 검색 결과"));
    const pageList = el("ul", "list");
    const moreHolder = el("div", "more-holder");
    results.append(pageList, moreHolder);
    renderPageHits(pageList, moreHolder);
  }
}

/** Build the tab buttons. Tapping a tab clears the search and shows that tab. */
function buildTabs() {
  TABS.forEach((tab) => {
    const button = el("button", "tab", tab.label);
    button.type = "button";
    button.dataset.tab = tab.id;
    button.setAttribute("role", "tab");
    button.addEventListener("click", () => {
      input.value = "";
      clearButton.hidden = true;
      renderTab(tab.id);
    });
    tabBar.append(button);
  });
}

/** Toggle between the search view and the document list view. */
function toggleDocs() {
  const showDocs = docsView.hidden;
  docsView.hidden = !showDocs;
  mainView.hidden = showDocs;
  docsButton.textContent = showDocs ? "← 검색으로" : "자료 목록";
  if (showDocs) docsView.replaceChildren(docsPanel(store.manifest));
}

let searchTimer = null;
input.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, SEARCH_DELAY_MS);
});
clearButton.addEventListener("click", () => {
  input.value = "";
  runSearch();
  input.focus();
});
docsButton.addEventListener("click", toggleDocs);

footerInfo.textContent = store.manifest.builtAt ? `자료 갱신 ${store.manifest.builtAt}` : "";
buildTabs();
renderTab(DEFAULT_TAB);
// 기기 연결: 연결 링크(#sync=코드)로 열렸으면 먼저 연결하고, 저장·앱 켜짐·복귀 때마다 서버와 맞춤
connectFromLink();
startSync();
// 다른 기기에서 바뀐 내용이 들어오면 "오늘" 화면을 다시 그림 (검색 중이거나 다른 탭이면 그대로 둠)
// 단, 글을 입력하는 중이거나 수정창이 열려 있으면 입력이 지워지지 않도록 화면 갱신을 미뤘다가 입력이 끝나면 함
let refreshPending = false;
function isEditingNow() {
  const active = document.activeElement;
  const typing = active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) && active !== input;
  const draftText = [...results.querySelectorAll("input[type=text], textarea")].some((field) => field.value.trim() !== "");
  return Boolean(typing) || draftText || results.querySelector(".event-editor, .todo-editor") !== null;
}
function refreshTodayIfIdle() {
  if (input.value.trim() || activeTab !== "today") { refreshPending = false; return; }
  if (isEditingNow()) { refreshPending = true; return; }
  refreshPending = false;
  renderTab("today");
}
onSyncPulled(refreshTodayIfIdle);
document.addEventListener("focusout", () => {
  if (refreshPending) setTimeout(refreshTodayIfIdle, 300);   // 입력창에서 벗어난 직후 상태를 확인하고 갱신
});
loadAllPages(store, () => {
  if (input.value.trim()) runSearch();   // refresh results as more documents arrive
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((error) => console.warn("service worker failed", error));
}
