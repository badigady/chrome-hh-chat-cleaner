/* hh — решения о чатах.
 *
 * Только признаки и правила. Ни сети, ни DOM, ни таймеров: всё, что
 * здесь есть, можно прогнать в node по настоящим ответам сервера
 * (test/verdicts.test.js). Всё, что ходит в сеть, — в cleaner.js.
 *
 * Правило, которому подчинено всё остальное: если нет полной уверенности,
 * что чат можно покинуть, — чат не покидается. Чат с неопознанным
 * признаком или непривычной формой ответа остаётся нетронутым.
 *
 * ── Про признаки ────────────────────────────────────────────────────────
 *
 * 1. ОТКАЗ
 *    negotiation_topics[topicId].currentApplicantState === "DISCARD".
 *    Проверено на живом аккаунте: в полном обходе встречаются только
 *    RESPONSE, INTERVIEW и DISCARD, других значений нет — значит признак
 *    не пропускает отказы.
 *
 * 2. ВАКАНСИЯ В АРХИВЕ
 *    Форма 2026-12: status.archived === true у объекта вакансии.
 *    archived приходит булевым у каждой вакансии — живая сверка
 *    2026-12-07 на 2177 вакансиях: 861 true, 1316 false, других значений
 *    нет. Плашка «Вакансия в архиве» в шапке чата подтвердилась у
 *    архивных (включая disabled и hiddenInArchive) и отсутствовала у
 *    неархивного.
 *    Форма 2026-10: присутствие ключа "archived" с обёрткой
 *    {"@hidden": ...} — проверено на 914 вакансиях, расхождений ноль.
 *    Прежний прокси closedForApplicants давал 26 ложных срабатываний и
 *    ноль точных, поэтому не используется.
 *    Формы значения, отличные от проверенных, дают «не уверен».
 *
 * 3. ПЕРЕПИСКА ОТКЛЮЧЕНА
 *    vacancy.chatWritePossibility === "DISABLED" — работодатель отключил
 *    переписку по вакансии. Живая сверка 2026-12-07: из 1311 вакансий
 *    значение было только DISABLED (69) или ENABLED_AFTER_INVITATION
 *    (1242), третьих значений нет. У двух отключённых чатов в шапке
 *    «Работодатель отключил переписку по данной вакансии», у обычного
 *    такой плашки нет; chat_data подтвердила
 *    DISABLED_FOR_APPLICANT_BY_VACANCY_SETTINGS / DISABLED_BY_EMPLOYER.
 *    Другие значения, включая незнакомые, — «не уверен»: чат не трогаем.
 *
 * ── Какие элементы списка вообще рассматриваются ───────────────────────
 *
 * Только элементы с type === "NEGOTIATION" — переписка по отклику на
 * вакансию. В списке встречаются и другие типы, и их не трогаем никогда:
 *
 *   COMMON  — переписка без вакансии (подтип WITHOUT_VACANCY);
 *   SUPPORT — обращение в поддержку.
 *
 * Живая проверка 2026-10-09: из 915 элементов — NEGOTIATION 912,
 * COMMON 2, SUPPORT 1. У COMMON, как и у отклика, есть операция
 * LEAVE_CHAT, поэтому фильтр по типу — не формальность: без него
 * «обычная» переписка могла бы попасть под правило.
 *
 * Элемент с неизвестным или отсутствующим type не рассматривается:
 * незнакомое — значит «не уверен».
 *
 * Все три признака лежат прямо в ответе списка чатов. Поэтому расширению
 * нужен ровно один запрос на страницу списка и ни одного запроса сверх
 * этого: никакой детализации по каждому чату оно не делает.
 */

/**
 * Разделы страницы списка чатов: true — раздел приходил объектом,
 * false — на этой странице его не было вовсе.
 * @typedef {{negotiation_topics: boolean, vacancies: boolean,
 *            chatsDisplayInfo: boolean}} HhListPageSections
 */

/**
 * Итог разбора одной страницы списка (parseListPage): при ok === true
 * есть items/found/sections; при ok === false — только reason.
 * @typedef {{ok: true, items: Array<Object>, found: (number|null),
 *            sections: HhListPageSections} |
 *           {ok: false, reason: string}} HhListPageResult
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HhVerdicts = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var REFUSAL_STATE = 'DISCARD';
  var ARCHIVED_KEY = 'archived';
  var ARCHIVED_WRAPPER = '@hidden';
  var VACANCY_STATUS_KEY = 'status';
  var WRITE_POSSIBILITY_KEY = 'chatWritePossibility';
  var WRITE_DISABLED = 'DISABLED';
  var LEAVE_OP = 'LEAVE_CHAT';
  var CHAT_TYPE = 'NEGOTIATION';

  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  /* рассматриваем только отклики по вакансиям -------------------------- */
  function isNegotiation(item) {
    return ((item || {}).type) === CHAT_TYPE;
  }

  /* тексты всплывающей плашки -----------------------------------------
   *
   * Плашки — единственный видимый отклик расширения: кнопки и панели у
   * него нет. Тексты держим здесь, среди чистых функций, чтобы их можно
   * было проверить в node (test/verdicts.test.js), без DOM и таймеров.
   */
  // формы слова «чат» для текста плашки о покидании
  var LEFT_FORMS = { one: 'чат', few: 'чата', many: 'чатов' };
  // зелёная плашка, когда чатов для покидания не нашлось
  var NO_CHATS_MESSAGE = 'не найдено чатов для покидания';

  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && !(m100 >= 12 && m100 <= 14)) return few;
    return many;
  }

  // красная плашка: сколько чатов реально покинуто по ответу /bulk/leave
  function leftMessage(n) {
    return 'Покинуто ' + n + ' ' +
      plural(n, LEFT_FORMS.one, LEFT_FORMS.few, LEFT_FORMS.many);
  }

  // «карта» — объект не-массив: именно так на сервере приходят разделы
  // ресурсов и словари id; всё остальное (строка, число, массив) — не карта
  function isMap(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  // Служебные имена Object, которым нельзя становиться полями наших
  // словарей. Ключи приходят из ответа сервера (SEC-07): объект вида
  // {"__proto__": {...}} — обычное собственное поле разобранного JSON, и
  // присвой мы его как обычно, он поменял бы прототип накопленного.
  function forbiddenKey(k) {
    return k === '__proto__' || k === 'prototype' || k === 'constructor';
  }

  // Поверхностная копия записи ресурсов (VRD-07): скан хранит собственные
  // объекты, а не ссылки на объекты страницы. Иначе правка ответа сайта
  // после накопления меняла бы вердикты по всему обходу.
  function copyRecord(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.slice();
    var out = Object.create(null);
    for (var k in value) {
      if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
      if (forbiddenKey(k)) continue;
      out[k] = value[k];
    }
    return out;
  }

  function assign(target, source) {
    if (!target || !source || typeof source !== 'object') return target;
    for (var k in source) {
      // собственные ключи и только те, что не могут испортить словарь
      if (!Object.prototype.hasOwnProperty.call(source, k)) continue;
      if (forbiddenKey(k)) continue;
      target[k] = copyRecord(source[k]);
    }
    return target;
  }

  // Ссылки на ресурсы: только массив. Строка вместо массива дала бы
  // посимвольный перебор («не уверен» — ищем по пустому списку)
  function ids(item, kind) {
    var v = ((item || {}).resources || {})[kind];
    return Array.isArray(v) ? v : [];
  }

  /* признак 1 — отказ ------------------------------------------------- */
  function refusalReason(item, resources) {
    var topics = (resources || {}).negotiation_topics || {};
    var list = ids(item, 'NEGOTIATION_TOPIC');
    for (var i = 0; i < list.length; i++) {
      var t = topics[list[i]];
      if (t && t.currentApplicantState === REFUSAL_STATE) return 'отказ';
    }
    return null;
  }

  /* признак 2 — вакансия в архиве -------------------------------------
   *
   * Две формы признака, обе наблюдались на живом сервере:
   *
   *   а) status.archived === true — форма 2026-12. archived приходит
   *      булевым у каждой вакансии: живая сверка 2026-12-07 на 2177
   *      вакансиях дала 861 true и 1316 false, третьих значений нет.
   *      У трёх архивных чатов (включая disabled и hiddenInArchive)
   *      плашка «Вакансия в архиве» в шапке чата подтвердилась, у
   *      неархивного — плашки нет;
   *   б) ключ archived с обёрткой {"@hidden": ...} — форма 2026-10.
   *
   * Всё, что не совпало ни с одной формой, — «не уверен» только по ЭТОЙ
   * вакансии (VRD-01): перебор продолжается, вторая вакансия чата может
   * дать точный признак. Выход с null обнулял уверенность по чату целиком,
   * и настоящая архивная вакансия не проверялась вовсе.
   */
  function vacancyArchived(v) {
    if (!v || typeof v !== 'object') return false;
    var st = v[VACANCY_STATUS_KEY];
    if (st && typeof st === 'object' && !Array.isArray(st) &&
        st[ARCHIVED_KEY] === true) {
      return true;
    }
    if (has(v, ARCHIVED_KEY) && v[ARCHIVED_KEY] &&
        typeof v[ARCHIVED_KEY] === 'object' &&
        has(v[ARCHIVED_KEY], ARCHIVED_WRAPPER)) {
      return true;
    }
    return false;
  }

  function archivedReason(item, resources) {
    var vacs = (resources || {}).vacancies || {};
    var list = ids(item, 'VACANCY');
    for (var i = 0; i < list.length; i++) {
      if (vacancyArchived(vacs[list[i]])) return 'вакансия в архиве';
    }
    return null;
  }

  /* признак 3 — переписка отключена ------------------------------------
   *
   * Сигнал живёт в ресурсе вакансии, а не в самом чате: у элемента списка
   * поля writePossibility нет, у vacancy — chatWritePossibility. Живая
   * сверка 2026-12-07: из 1311 вакансий только DISABLED (69) и
   * ENABLED_AFTER_INVITATION (1242). У отключённых чатов шапка говорит
   * «Работодатель отключил переписку по данной вакансии», у обычного
   * такой плашки нет. chat_data подтвердила причину: DISABLED_BY_EMPLOYER.
   *
   * Точное совпадение со строкой DISABLED: любое другое значение —
   * «не уверен», чат остаётся.
   */
  function writeDisabledReason(item, resources) {
    var vacs = (resources || {}).vacancies || {};
    var list = ids(item, 'VACANCY');
    for (var i = 0; i < list.length; i++) {
      var v = vacs[list[i]];
      if (v && typeof v === 'object' &&
          v[WRITE_POSSIBILITY_KEY] === WRITE_DISABLED) {
        return 'переписка отключена';
      }
    }
    return null;
  }

  /* признаки, которые видны прямо в ответе списка --------------------- */
  function listReasons(item, resources) {
    var out = [];
    var r1 = refusalReason(item, resources);
    var r2 = archivedReason(item, resources);
    var r3 = writeDisabledReason(item, resources);
    if (r1) out.push(r1);
    if (r2) out.push(r2);
    if (r3) out.push(r3);
    return out;
  }

  /* сервер разрешает покидать не каждый чат ---------------------------- */
  function canLeave(item) {
    var allowed = ((item || {}).operations || {}).allowed;
    // Не массив — «не уверен» (VRD-03): у строки «FORBID_LEAVE_CHAT»
    // indexOf нашлась бы подстрока «LEAVE_CHAT», и чат ушёл бы в POST;
    // у объекта indexOf не было бы вовсе — падение вместо ответа.
    if (!Array.isArray(allowed)) return false;
    return allowed.indexOf(LEAVE_OP) !== -1;
  }

  /* id чата: пустой, булев, объектный или бесконечный — не id (VRD-02).
   * Элемент с таким id отбраковывается до рождения записи: мусорный id не
   * должен дойти до POST /bulk/leave («не уверен — не выходить»).
   * Числовые и строковые id равноправны: в API id — число
   * (docs/bulk-leave.md:81-83), и String() приводит оба к одному виду.
   * Ноль — валидный id: Number.isFinite(0) истинен.
   */
  function validChatId(raw) {
    if (raw === null || raw === undefined || raw === '') return false;
    if (typeof raw === 'boolean' || typeof raw === 'object') return false;
    if (typeof raw === 'number' && !isFinite(raw)) return false;
    return true;
  }

  /* Сборка записей о чатах — здесь и рождается reasons.
   *
   * Инвариант: у каждой записи reasons есть всегда, даже когда это пустой
   * массив. Именно его не было: признаки считались в двух разных местах,
   * и чат с признаком получал reasons === undefined, на чём падало
   * расширение (undefined.length). Считаем один раз, здесь, при рождении
   * записи.
   */
  function buildChats(items, resources, displayInfo) {
    var info = displayInfo || {};
    // только отклики: COMMON и SUPPORT (и любой незнакомый тип) отсеиваются
    return (items || []).filter(isNegotiation)
      .map(function (item) {
        var raw = (item || {}).id;
        // невалидный id — записи не будет вовсе, а не запись с «undefined»
        if (!validChatId(raw)) return null;
        var d = info[raw] || {};
        return {
          id: String(raw),
          title: d.title || null,
          employer: d.subtitle || null,
          canLeave: canLeave(item),
          reasons: listReasons(item, resources)
        };
      })
      .filter(Boolean);
  }

  /* Накопление ответов страниц.
   *
   * Сервер отдаёт ресурсы вместе с той страницей чатов, на которые они
   * ссылаются, поэтому ключ чата может оказаться на любой из ~46 страниц.
   * Накапливать нужно по всему обходу: если оставить содержимое только
   * последней страницы, признаки не найдут ничего — на последней странице
   * около 15 записей из 915, и ключа archived среди них может не быть.
   */
  // Словарь «раздел хоть раз приходил» (VRD-06): false — не видели ни на
  // одной странице, true — хотя бы на одной пришёл объектом. Снимать true
  // обратно нечем: отсутствие раздела на следующей странице ничего не
  // отменяет, и повторная страница идемпотентна.
  function newSections() {
    var s = Object.create(null);
    s.negotiation_topics = false;
    s.vacancies = false;
    s.chatsDisplayInfo = false;
    return s;
  }

  function newScan() {
    // Словари с null-прототипом (SEC-07): ключи приходят с сервера, и имя
    // вида "constructor" не должно находить служебное свойство Object.
    // has() читает собственные поля через Object.prototype.hasOwnProperty,
    // поэтому с null-прототипом работает так же, как с обычным объектом.
    return {
      resources: {
        negotiation_topics: Object.create(null),
        vacancies: Object.create(null)
      },
      displayInfo: Object.create(null),
      sections: newSections()
    };
  }

  function accumulatePage(scan, page) {
    if (!isMap(scan)) return scan;
    // накопитель могли создать и вручную (так делают тесты) — чиним
    // недостающие словари вместо падения
    if (!isMap(scan.resources)) scan.resources = {};
    if (!isMap(scan.resources.negotiation_topics)) scan.resources.negotiation_topics = Object.create(null);
    if (!isMap(scan.resources.vacancies)) scan.resources.vacancies = Object.create(null);
    if (!isMap(scan.displayInfo)) scan.displayInfo = Object.create(null);
    if (!isMap(scan.sections)) scan.sections = newSections();

    // страница могла не прийти вовсе — это не ошибка накопления
    var src = isMap(page) ? page : {};
    var res = isMap(src.resources) ? src.resources : {};
    assign(scan.resources.negotiation_topics, res.negotiation_topics);
    assign(scan.resources.vacancies, res.vacancies);
    assign(scan.displayInfo, src.chatsDisplayInfo);
    if (isMap(res.negotiation_topics)) scan.sections.negotiation_topics = true;
    if (isMap(res.vacancies)) scan.sections.vacancies = true;
    if (isMap(src.chatsDisplayInfo)) scan.sections.chatsDisplayInfo = true;
    return scan;
  }

  /* Разбор одной страницы списка чатов (ARCH-01, ARCH-03).
   *
   * Единственное место, где тело ответа /chatik/api/chats превращается в
   * данные, с которыми работает остальной код. Всё, что не похоже на
   * страницу списка, — отказ с причиной, а не исключение: функция ничего
   * не бросает при любом входе, потому что «не уверен» должно читаться
   * как ok === false, а не как разрыв обработки пачки.
   *
   * Размещение полей — как в живом ответе (src/cleaner.js:401, :456):
   * items и found лежат в chats, resources и chatsDisplayInfo — наверху.
   * Массив items не копируется: он только читается.
   */

  // found — общее число чатов на сервере; не число — null, выдумывать
  // нечего (0 — число и остаётся нулём)
  function foundNumber(chats, data) {
    var f = chats.found;
    if (typeof f !== 'number' || !isFinite(f)) f = data.found;
    return (typeof f === 'number' && isFinite(f)) ? f : null;
  }

  /**
   * @param {*} data — тело ответа /chatik/api/chats как есть
   * @returns {HhListPageResult} — никогда не бросает
   */
  function parseListPage(data) {
    if (!isMap(data)) return { ok: false, reason: 'not-object' };

    var chats = data.chats;
    if (!isMap(chats)) return { ok: false, reason: 'no-chats' };
    if (!Array.isArray(chats.items)) return { ok: false, reason: 'items-not-array' };

    // resources может не быть вовсе; если есть — это карта, и её разделы
    // тоже карты (иначе признаки читать не по чему)
    var res = null;
    if (has(data, 'resources')) {
      if (!isMap(data.resources)) return { ok: false, reason: 'resources-not-object' };
      res = data.resources;
      if (has(res, 'negotiation_topics') && !isMap(res.negotiation_topics)) {
        return { ok: false, reason: 'resources-not-object' };
      }
      if (has(res, 'vacancies') && !isMap(res.vacancies)) {
        return { ok: false, reason: 'resources-not-object' };
      }
    }

    if (has(data, 'chatsDisplayInfo') && !isMap(data.chatsDisplayInfo)) {
      return { ok: false, reason: 'display-not-object' };
    }

    var sections = Object.create(null);
    sections.negotiation_topics = res !== null && isMap(res.negotiation_topics);
    sections.vacancies = res !== null && isMap(res.vacancies);
    sections.chatsDisplayInfo = isMap(data.chatsDisplayInfo);

    return {
      ok: true,
      items: chats.items,
      found: foundNumber(chats, data),
      sections: /** @type {HhListPageSections} */ (sections)
    };
  }

  return {
    NO_CHATS_MESSAGE: NO_CHATS_MESSAGE,
    plural: plural,
    leftMessage: leftMessage,
    isNegotiation: isNegotiation,
    listReasons: listReasons,
    canLeave: canLeave,
    buildChats: buildChats,
    newScan: newScan,
    accumulatePage: accumulatePage,
    parseListPage: parseListPage
  };
});
