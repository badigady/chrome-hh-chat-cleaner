// Объявления для вещей, которых нет в типах DOM, но которые есть в коде.
//
//   HhVerdicts        — вешается самим verdicts.js (UMD-футер: root.HhVerdicts = api).
//                       Тип — ЯВНЫЙ интерфейс HhVerdictsApi ниже, а не вывод из
//                       verdicts.js: tsc 7.0.2 не выводит экспорты из JS с
//                       UMD-футером (ни из условного, ни из безусловного
//                       module.exports), и прежний `import type * as Verdicts`
//                       сворачивался в any — любое V.* в cleaner.js проходило
//                       проверку молча (ARCH-06). Список полей дублируется
//                       сознательно: переименуете метод в verdicts.js — ошибка
//                       появится здесь и в cleaner.js. Текущий API (10 полей):
//                       NO_CHATS_MESSAGE, plural, leftMessage, isNegotiation,
//                       listReasons, canLeave, buildChats, newScan,
//                       accumulatePage, parseListPage.
//
//   globalServiceVars — приходит со стороны сайта hh.ru, расширением не создаётся.
//                       Ключ — либо "chatik", либо areaId региона. В cleaner.js
//                       читается defensively (serviceVars → apiBase, getXsrf),
//                       поэтому каждое поле — необязательное.
//
//   __hhHooked / __hhListRequest — метки расширения. __hhHooked — на
//                       прототипе (XMLHttpRequest.prototype, window.fetch),
//                       __hhListRequest — на отдельном объекте запроса.
//                       Их ставят hookXHR/hookFetch: не перехватить
//                       XHR/fetch дважды, помнить, что запрос — загрузка
//                       списка. Нативные объекты браузера таких полей не
//                       имеют — объявляем, иначе каждое обращение даёт
//                       ошибку TS2339.
//
//   chrome.runtime      — есть только у content script в изолированном мире;
//                       в главном мире страницы chrome.runtime отсутствует.
//                       cleaner.js по этому признаку определяет мир запуска.

// Контракт verdicts.js — СОЗНАТЕЛЬНЫЙ РУЧНОЙ ДУБЛИКАТ: tsc 7.0.2 не выводит
// экспорты из UMD JS (src/verdicts.js:65-70), вывести тип из verdicts.js
// нельзя; при изменении контракта — править здесь и в verdicts.js синхронно.
// Сигнатуры соответствуют фактическому коду verdicts.js (тела функций и
// return-объект :372-383). Имена HhVerdicts* нарочно отличаются от глобальных
// JSDoc-typedef'ов HhListPageSections/HhListPageResult из verdicts.js: те
// объявлены в глобальной области видимости и пересекаться с ними не должны.

// Раздел страницы списка: true — раздел приходил объектом хотя бы на одной
// странице накопления (verdicts.js newSections/parseListPage).
type HhVerdictsSections = {
  negotiation_topics: boolean;
  vacancies: boolean;
  chatsDisplayInfo: boolean;
};

// Накопитель обхода — ровно форма newScan() (verdicts.js:272-285): словари
// на Object.create(null), ключи приходят с сервера.
type HhVerdictsScan = {
  resources: {
    negotiation_topics: { [resourceId: string]: any };
    vacancies: { [resourceId: string]: any };
  };
  displayInfo: { [chatId: string]: any };
  sections: HhVerdictsSections;
};

// Запись о чате — форма buildChats() (verdicts.js:232-250). reasons есть
// всегда, даже пустым массивом: инвариант buildChats, а не опция.
type HhVerdictsChat = {
  id: string;
  title: string | null;
  employer: string | null;
  canLeave: boolean;
  reasons: string[];
};

// Итог parseListPage (verdicts.js:334-370): ok:true → items/found/sections,
// ok:false → только reason. Точное объединение — на нём и ловится обращение
// к чужому полю результата (parsed.okZZZ → TS2339).
type HhVerdictsPageResult =
  | { ok: true; items: any[]; found: number | null; sections: HhVerdictsSections }
  | { ok: false; reason: string };

// Публичный API verdicts.js — десять полей return-объекта (:372-383).
// Параметры-«данные сервера» (item/data/page) широкие намеренно: verdicts.js
// принимает что угодно и сам решает «не уверен». Точность обязательна на
// именах методов и на форме результатов — иначе гейт ARCH-06 бессмысленен.
interface HhVerdictsApi {
  NO_CHATS_MESSAGE: string;
  plural(n: number, one: string, few: string, many: string): string;
  leftMessage(n: number): string;
  isNegotiation(item: any): boolean;
  listReasons(item: any, resources: any): string[];
  canLeave(item: any): boolean;
  buildChats(items: any, resources: any, displayInfo: any): HhVerdictsChat[];
  newScan(): HhVerdictsScan;
  accumulatePage(scan: HhVerdictsScan, page: any): HhVerdictsScan;
  parseListPage(data: any): HhVerdictsPageResult;
}

type FetchFn = typeof fetch;

// Конфигурация чатика, приходящая со страницы: globalServiceVars.chatik
// либо запись по areaId (docs/bulk-leave.md:41-43, 381-382).
type ChatikVars = {
  apiHost?: string;
  staticHost?: string;
  build?: string;
  xsrfToken?: string;
};

declare global {
  interface Window {
    HhVerdicts: HhVerdictsApi;
    globalServiceVars?: { [areaId: string]: ChatikVars | undefined; chatik?: ChatikVars };
    fetch: FetchFn & { __hhHooked?: boolean };
    // chrome.runtime есть только у content script в изолированном мире;
    // cleaner.js по нему определяет мир запуска (главный/изолированный)
    chrome?: { runtime?: { id?: string } };
  }

  // __hhHooked ставится на XMLHttpRequest.prototype (hookXHR), а
  // __hhListRequest — на конкретный объект запроса (proto.open). Оба видны
  // через этот интерфейс: тип прототипа — тот же XMLHttpRequest.
  interface XMLHttpRequest {
    __hhHooked?: boolean;
    __hhListRequest?: boolean;
  }
}

export {};
