/* hh — чистка чатов.
 *
 * Расширение работает само, в фоне, без единой кнопки: перехваченный
 * xhr-ответ сайта /chatik/api/chats читается, все чаты этого ответа
 * проверяются по встроенному алгоритму (verdicts.js), ненужные покидаются
 * POST /chatik/api/bulk/leave, и в правом верхнем углу появляется ровно
 * одна плашка на пачку: красная «Покинуто N чатов», когда покинут хотя бы
 * один чат, жёлтая «покидание остановлено…», когда обрыв не дал покинуть
 * ни одного, и зелёная «не найдено чатов для покидания», когда подходящих
 * чатов не нашлось. Прерывание показывается обязательно: applied — это
 * только то, что ушло до обрыва, и молчать об остальном нельзя. После
 * этой плашки расширение не делает ничего: не перечитывает список, не
 * верифицирует, не показывает других сообщений.
 *
 * Ненужные — ровно по трём признакам и только по ним:
 *
 *   1. ОТКАЗ               — currentApplicantState === "DISCARD";
 *   2. ВАКАНСИЯ В АРХИВЕ   — status.archived === true (форма 2026-12)
 *                            либо есть ключ "archived" с обёрткой
 *                            {"@hidden": ...} (форма 2026-10);
 *   3. ПЕРЕПИСКА ОТКЛЮЧЕНА — vacancy.chatWritePossibility === "DISABLED".
 *
 * Все три признака лежат прямо в ответе списка чатов, поэтому расширение
 * использует только данные перехваченного ответа: никакого повторного
 * GET списка и никаких других сетевых вызовов, кроме самого покидания.
 *
 * Ресурсы страниц (negotiation_topics, vacancies, chatsDisplayInfo)
 * накапливаются между пачками одной страницы: сервер отдаёт ресурс вместе
 * с той страницей, на которую он ссылается, и ключ чата может лежать не
 * там, где сам чат. Из состояния обхода накапливается только это — ни
 * «уже покинутых» id, ни хода рассуждений расширение не хранит.
 *
 * Ничего больше не проверяется: ни даты последнего сообщения, ни того,
 * кто кому отвечал, ни «как давно молчат». Никакой оценочности.
 *
 * ── Правило, которому подчинено всё ────────────────────────────────────
 *
 * Нет полной уверенности, что чат можно покинуть, — чат НЕ покидается.
 * Чат с неопознанным признаком, непривычной формой ответа или
 * нечитаемым телом ответа остаётся как есть: пачка не обрабатывается и
 * плашки не показывает вовсе — «не найдено чатов» значит «посмотрели и не
 * нашли», а не «мы не посмотрели».
 *
 * ── Когда срабатывает ──────────────────────────────────────────────────
 *
 * Когда сам сайт загружает страницу чатов — первую или очередную
 * подгрузку пачки (по 20 чатов, в том числе периодически, без нашего
 * участия): перехвачен xhr-ответ, расширение обрабатывает ровно его.
 * Вглубь курсорной пагинации оно не уходит и от простой прокрутки
 * ничего не делает.
 *
 * Загрузка страницы ловится перехватом запроса списка самим сайтом
 * (`GET /chatik/api/chats`): расширение перехватывает XHR/fetch и
 * читает тело самого ответа — без повторного запроса. Перехват работает
 * там, где браузер исполняет "world": "MAIN" (Chrome, Edge).
 *
 * Перехват ставится на document_start — до кода сайта, поэтому не
 * пропускается ни первый запрос списка, ни сам факт открытия страницы.
 * Если на странице чатов не перехвачено НИ ОДНОГО ответа списка (первая
 * пачка пришла через SSR, не XHR/fetch), расширение делает ровно один свой
 * fetch к списку — он же сам себя и перехватывает (через hookFetch),
 * это безопасно и не порождает петель. Критерий — именно перехваченный
 * ответ, а не обработанная пачка: первая пачка могла прийти и не
 * обработаться (не та страница, нечитаемое тело), и повторный запрос был
 * бы просто вторым таким же запросом.
 *
 * Повторные заходы безопасны: покинутый чат просто исчезает из списка,
 * а каждый следующий xhr-ответ страницы — самостоятельная пачка.
 * Никакого локального списка «уже покинутых» расширение не ведёт.
 *
 * Работает целиком на куках текущей сессии hh.ru: ни токенов, ни паролей
 * расширению не нужно — запросы уходят с теми же куками, что и у сайта.
 */
(function () {
  'use strict';

  var V = window.HhVerdicts;
  if (!V) {
    console.error('[hh] verdicts.js не загрузился — расширение не работает');
    return;
  }

  var LOG = '[hh] ';

  // Адрес api-хоста сайт подставляет по региону: docs/bulk-leave.md:41-47
  // (INFERRED — «на другой регион хост может быть другим», проверено только
  // для текущего). Поэтому рабочий адрес берётся со страницы, а зашитый —
  // запасной вариант, и он же граница доверия: с куками сессии мы не ходим
  // ни на какой хост, кроме hh-зоны текущей страницы.
  var API_PATH = '/chatik/api';
  // SEC-11: запасной хост вычисляется из зоны страницы (chatik.hh.ru для
  // hh.ru, chatik.hh.kz для hh.kz), а не зашит жёстко: на другом регионе
  // хардкод увёл бы куки сессии не туда. pageZone — function declaration,
  // видна здесь благодаря hoisting.
  var API_HOST_FALLBACK = 'https://chatik.' + (pageZone() || 'hh.ru');
  // разрешаем только https-хост вида chatik.hh.ru / api.hh.kz — не что попало
  var HH_HOST_RE = /^https:\/\/([a-z0-9-]+\.)+hh\.[a-z]{2,}$/i;

  // кешируется только значение, взятое со страницы; запасной адрес — нет:
  // на document_start конфигурация сайта ещё могла не появиться
  var apiBaseCached = null;

  // размер пачки при покидании — ровно такой же, как у самого сайта
  var LEAVE_CHUNK = 20;
  // пауза между пачками покидания, чтобы не лить запросы подряд
  var LEAVE_DELAY_MS = 700;

  // путь запроса, которым сайт ходит за списком чатов
  var LIST_PATH = '/chatik/api/chats';

  // потолок очереди: пачки, пришедшие, пока обработка шла. Очередь — не
  // склад ответов сервера: переполнение значит, что мы отстаём, и новая
  // пачка честно пропускается (сайт отдаст её снова при прокрутке)
  var PENDING_MAX = 20;

  // Диагностика: ход работы пишется в консоль страницы (F12 → Console).
  // По умолчанию выключена — расширение живёт на странице пользователя.
  // Включить: этот флаг в true либо ?hhCleanerDebug в адресе страницы чатов.
  var DEBUG = /[?&]hhCleanerDebug\b/.test(location.search);

  function dbg(message) {
    if (!DEBUG) return;
    console.info(LOG + message);
  }

  /* ------------------------------------------------------------------ */
  /* сеть                                                                */
  /* ------------------------------------------------------------------ */

  // Текст ошибки — всегда строка, и в ней не может оказаться литералов
  // «null»/«undefined»: у Error берём message, строку отдаём как есть,
  // остальное — через String(). Сказать нечего (reject без Error, пустой
  // message) — пустая строка: это «обрыв был, текста нет», а не «ошибки не
  // было»; сам факт обрыва хранится отдельно (stopped в leaveChats).
  function errText(e) {
    if (typeof e === 'string') return e;
    if (e === null || e === undefined) return '';
    var m = e.message;
    if (typeof m === 'string' && m) return m;
    var s = String(e);
    return (s && s !== 'undefined' && s !== 'null') ? s : '';
  }

  // для лога и текстов ошибок: абсолютный адрес подменяем путём api
  function tag(url) {
    return String(url).replace(/^https?:\/\/[^/]+\/chatik\/api/, API_PATH);
  }

  // Конфигурация чатика на странице: либо globalServiceVars.chatik, либо
  // запись по areaId — docs/bulk-leave.md:41-43, 381-382.
  // CLN-08: первой брать любую запись с apiHost нельзя — на странице их
  // несколько, и первая может вести не в чатик. Порядок: chatik-запись с
  // apiHost; затем areaId-запись, у которой apiHost содержит «chatik»;
  // затем chatik-запись без apiHost (xsrfToken по-прежнему берём из неё);
  // затем первая запись с apiHost.
  function serviceVars() {
    var g = window.globalServiceVars;
    if (!g || typeof g !== 'object') return null;
    var chatik = (g.chatik && typeof g.chatik === 'object') ? g.chatik : null;
    if (chatik && typeof chatik.apiHost === 'string') return chatik;
    var firstWithHost = null;
    for (var k in g) {
      if (!Object.prototype.hasOwnProperty.call(g, k)) continue;
      var v = g[k];
      if (!v || typeof v !== 'object' || typeof v.apiHost !== 'string') continue;
      if (v.apiHost.indexOf('chatik') !== -1) return v;
      if (!firstWithHost) firstWithHost = v;
    }
    // chatik-записи с apiHost нет: возвращаем chatik (в ней лежит
    // xsrfToken), иначе — первую запись с apiHost
    return chatik || firstWithHost;
  }

  // Зона hh текущей страницы: hh.ru, hh.kz… Пусто — если определить нечего.
  function pageZone() {
    var m = String(location.hostname || '').match(/hh\.[a-z]{2,}$/i);
    return m ? m[0].toLowerCase() : '';
  }

  // CLN-09: предупреждение об отказе — ровно одно на документ: apiBase()
  // вызывается на каждый запрос, и молотить одним и тем же в консоль нельзя
  var apiBaseWarned = false;

  // SEC-06: доверие к apiHost со страницы узкое: принимаем только chatik-хост
  // своей зоны — «chatik.<зона>» или «*.chatik.<зона>». HH_HOST_RE остаётся
  // общей границей (https + hh-зона), но её одной мало: хост вида
  // https://api.hh.ru её проходил, а куки сессии ушли бы не в чатик.
  function isZoneChatikHost(host, zone) {
    if (!zone) return false;
    var m = host.toLowerCase().match(/^https:\/\/([^/]+)$/);
    if (!m) return false;
    var hostPart = m[1];
    var expected = 'chatik.' + zone.toLowerCase();
    return hostPart === expected ||
      (hostPart.length > expected.length + 1 &&
       hostPart.slice(-(expected.length + 1)) === '.' + expected);
  }

  function apiBase() {
    if (apiBaseCached) return apiBaseCached;
    var v = serviceVars();
    var host = String((v && v.apiHost) || '').replace(/\/+$/, '');
    if (!host) return API_HOST_FALLBACK;
    var zone = pageZone();
    if (!HH_HOST_RE.test(host) || !isZoneChatikHost(host, zone)) {
      // чужой хост с куками сессии нам не нужен — остаёмся на запасном
      if (!apiBaseWarned) {
        apiBaseWarned = true;
        console.warn(LOG + 'apiHost со страницы не chatik-хост hh-зоны «' +
          host + '» — работаю с ' + API_HOST_FALLBACK);
      }
      return API_HOST_FALLBACK;
    }
    apiBaseCached = host;
    return host;
  }

  function leaveUrl() { return apiBase() + API_PATH + '/bulk/leave'; }
  function listUrl() { return apiBase() + API_PATH + '/chats'; }

  var xsrfToken = null;

  // Сайт шлёт этот токен на все обращения к api-хосту; он лежит и в куке
  // _xsrf, и в конфигурации страницы. Проверено на живом POST 2026-10-09.
  function getXsrf() {
    if (xsrfToken) return xsrfToken;
    var m = document.cookie.match(/(?:^|;\s*)_xsrf=([^;]+)/);
    if (m && m[1]) {
      // CLN-02: кука — не гарантированная URI-последовательность,
      // decodeURIComponent на виде «%zz» бросает URIError. Тогда берём
      // сырое значение: серверу отправляем ровно то, что лежит в куке.
      // Значение заведомо непустое (m[1] уже непустое), так что мусор в
      // кеш не попадает; при отказе сервера forgetXsrf сбросит токен как раньше.
      var raw = m[1];
      try {
        raw = decodeURIComponent(raw);
      } catch (e) {
        // URIError — оставляем сырое значение куки
      }
      xsrfToken = raw;
      return xsrfToken;
    }
    var v = serviceVars();
    var tok = (v && v.xsrfToken) || '';
    // пустое значение не кешируем: кука могла появиться позже
    if (tok) xsrfToken = tok;
    return tok;
  }

  // Токен живёт ровно столько, сколько кука. При отказе сервера сбрасываем,
  // чтобы следующий чанк взял свежее значение: обязательность заголовка для
  // сервера — не доказана (docs/bulk-leave.md:167-168), и устаревший токен
  // выглядел бы как тихие отказы без причины.
  function forgetXsrf() { xsrfToken = null; }

  function postJSON(url, body) {
    // CLN-12: пустой токен не должен уходить пустым значением заголовка —
    // X-Xsrftoken добавляется только при непустом токене
    var headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest'
    };
    var tok = getXsrf();
    if (tok) headers['X-Xsrftoken'] = tok;
    // CLN-04: по таймауту запрос реально прерывается (AbortController), а
    // не остаётся висеть после отклонённого ожидания. После abort
    // состояние честно неизвестно: чат мог уйти, а мог и не уйти.
    var ctl = new AbortController();
    return withTimeout(fetch(url, {
      method: 'POST',
      credentials: 'include',
      signal: ctl.signal,
      headers: headers,
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.text().then(function (text) {
        if (!r.ok) {
          // сбрасываем токен: вдруг отказ из-за протухшей куки _xsrf —
          // следующий чанк возьмёт значение со страницы заново
          forgetXsrf();
          throw new Error('HTTP ' + r.status + ' на ' + tag(url));
        }
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
        if (parsed === null) throw new Error('нечитаемый ответ на ' + tag(url));
        return parsed;
      });
    }), REQUEST_MS, function () { ctl.abort(); });
  }

  function sleep(ms) {
    return new Promise(function (res) { setTimeout(res, ms); });
  }

  // Потолок на один запрос: если ответ не пришёл, обход падает ошибкой и
  // следующая активность запустит его заново — а не висит молча навсегда
  // (зависший обход блокировал бы все последующие поводы).
  var REQUEST_MS = 20000;

  // onTimeout — необязательный колбэк (CLN-04): по таймауту сначала
  // прерываем сам запрос, потом отклоняем ожидание
  function withTimeout(promise, ms, onTimeout) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () {
        if (onTimeout) onTimeout();
        reject(new Error('нет ответа ' + ms + ' мс'));
      }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); },
                   function (e) { clearTimeout(t); reject(e); });
    });
  }

  /* ------------------------------------------------------------------ */
  /* плашка                                                              */
  /* ------------------------------------------------------------------ */

  // Единственный видимый отклик расширения. Стили ставятся свойствами
  // элемента, а не через <style>: так их не блокирует CSP страницы.
  var TOAST_MS = 5000;
  var TOAST_FADE_MS = 250;
  var toastBox = null;

  function toastBoxEl() {
    if (toastBox && toastBox.parentNode) return toastBox;
    toastBox = document.createElement('div');
    toastBox.id = 'hh-cleaner-toasts';
    var s = toastBox.style;
    s.position = 'fixed';
    s.top = '16px';
    s.right = '16px';
    s.zIndex = '2147483647';
    s.display = 'flex';
    s.flexDirection = 'column';
    s.alignItems = 'flex-end';
    s.gap = '8px';
    s.pointerEvents = 'none';
    (document.body || document.documentElement).appendChild(toastBox);
    return toastBox;
  }

  function toast(text, kind) {
    // document_start: body ещё может не существовать — переносим показ на
    // момент готовности DOM, чтобы контейнер попал в body, а не в <html>.
    if (!document.body && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { toast(text, kind); },
        { once: true });
      return;
    }
    var el = document.createElement('div');
    el.setAttribute('data-hh-cleaner-toast', '');
    var s = el.style;
    s.maxWidth = '360px';
    s.padding = '10px 14px';
    s.borderRadius = '8px';
    s.font = '14px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    s.color = '#fff';
    s.background = kind === 'ok'   ? '#1f7a3d'      // зелёный — всё в порядке
                 : kind === 'left' ? '#c0392b'      // красный — покинули чаты
                 : kind === 'warn' ? '#9a5b00'      // жёлтый — внимание
                 : 'rgba(20, 20, 20, 0.92)';         // нейтральный
    s.boxShadow = '0 2px 10px rgba(0, 0, 0, 0.28)';
    s.opacity = '0';
    s.transform = 'translateY(-6px)';
    s.transition = 'opacity ' + TOAST_FADE_MS + 'ms ease, ' +
                   'transform ' + TOAST_FADE_MS + 'ms ease';
    el.textContent = text;
    toastBoxEl().appendChild(el);

    requestAnimationFrame(function () {
      s.opacity = '1';
      s.transform = 'translateY(0)';
    });
    // Время видимости по типу: зелёный 'ok' исчезает раньше (1 с),
    // красный 'left' и все прочие — как раньше, TOAST_MS (5 с).
    var visibleMs = kind === 'ok' ? 1000 : TOAST_MS;
    setTimeout(function () {
      s.opacity = '0';
      s.transform = 'translateY(-6px)';
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, TOAST_FADE_MS + 30);
    }, visibleMs);
  }

  /* ------------------------------------------------------------------ */
  /* покидание                                                           */
  /* ------------------------------------------------------------------ */

  function leaveChats(ids) {
    // stopped — отдельный факт обрыва: текст ошибки мог оказаться пустым, и
    // по непустоте текста обрыв отличать нельзя (иначе «ещё M чатов не
    // отправлено» исчезло бы вместе с текстом). error — всегда строка.
    var applied = 0, rejected = 0, sentChunks = 0, stopped = false, error = '';

    function chunk(from) {
      if (from >= ids.length) return Promise.resolve();
      var part = ids.slice(from, from + LEAVE_CHUNK);
      return postJSON(leaveUrl(), { chatIds: part })
        .then(function (r) {
          // Сервер отвечает applied/rejected массивами id (проверено боевым
          // POST 2026-10-09). Счётчики приходят с каждым ответом.
          applied += (Array.isArray(r.applied) ? r.applied.length : 0);
          rejected += (Array.isArray(r.rejected) ? r.rejected.length : 0);
          sentChunks++;
          // CLN-03: id помечаем отправленными сразу ПОСЛЕ успешного чанка.
          // До отправки — нельзя: ошибка чанка «сожгла» бы id навсегда, а
          // чат остался бы в списке.
          for (var i = 0; i < part.length; i++) sentInDoc[part[i]] = true;
          // CLN-11: пауза только если впереди ещё чанк; после последнего
          // ждать нечего
          if (from + LEAVE_CHUNK >= ids.length) return null;
          return sleep(LEAVE_DELAY_MS).then(function () {
            return chunk(from + LEAVE_CHUNK);
          });
        })
        .catch(function (e) {
          // как сайт: прерываемся, неотправленные остаются нетронутыми
          stopped = true;
          error = errText(e);
          return null;
        });
    }

    return chunk(0).then(function () {
      return {
        applied: applied, rejected: rejected, stopped: stopped,
        error: error, sentChunks: sentChunks
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* обработка пачки чатов из перехваченного ответа                      */
  /* ------------------------------------------------------------------ */

  // Единственная точка реакции: «сайт загрузил страницу чатов».
  // data — ответ /chatik/api/chats, прочитанный прямо из перехваченного
  // xhr (xhr.responseText) или fetch-ответа сайта (r.clone().json()) —
  // без повторного запроса; несёт флаг __hhOnChatPage: запрос ушёл со
  // страницы чатов (снят в момент СЕНД, в hookXHR/hookFetch — к ответу
  // SPA может уже подвинуть location.pathname, и живая проверка по пути
  // теряла первую пачку).
  // Счёт «покинуто» идёт по ответу /bulk/leave: applied — id чатов,
  // принятых API; расширением не верифицируется перечитыванием списка.
  // Если предыдущая пачка ещё обрабатывается, новая встаёт в очередь
  // pending и будет обработана, как только закончится текущая.
  function processBatch(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      dbg('пропуск: тело ответа списка — не объект (путь «' + location.pathname + '»)');
      return;
    }
    if (!data.__hhOnChatPage) {
      // запрос не со страницы чатов (или тело не объект) — «не уверен»:
      // пачка не обрабатывается, ничего не сломано. В очередь не ставим:
      // иначе её «доожидает» следующая пачка и обработается уже в другом
      // контексте
      dbg('пропуск: запрос списка не со страницы чатов (путь в момент send)');
      return;
    }
    if (running) {
      // предыдущая пачка ещё обрабатывается (leaveChats идёт с паузами
      // между чанками) — эта не теряется: встаёт в очередь и будет
      // обработана одна за другой после окончания текущей
      if (pending.length >= PENDING_MAX) {
        // ARCH-17: переполнение очереди видно не только в DEBUG — ровно
        // одно предупреждение на документ
        if (!pendingOverflowWarned) {
          pendingOverflowWarned = true;
          console.warn(LOG + 'очередь пачек полна (' + PENDING_MAX +
            ') — новые пачки пропускаются');
        }
        dbg('очередь полна (' + PENDING_MAX + ') — пачка пропущена');
        return;
      }
      pending.push(data);
      dbg('пачка уже в работе — в очередь (в очереди: ' + pending.length + ')');
      return;
    }
    runBatch(data);
  }

  // Ресурсы накапливаются между пачками одной страницы (verdicts.js:176-183):
  // сервер отдаёт negotiation_topics/vacancies вместе с той страницей, на
  // которую они ссылаются, поэтому ключ чата может лежать не там, где сам
  // чат. Свежий newScan() на пачку означал бы, что признаки читаются только
  // по ресурсам текущей страницы, — ровно тот дефект, который закрыт
  // тестами «регрессия на слияние ресурсов по страницам».
  var scan = V.newScan();

  // CLN-03: id, уже отправленные в этом документе. Защита от завышения
  // счётчика на устаревших снимках: в очереди и в гонке первичного fetch
  // одна и та же страница списка может прийти дважды, и второй раз чаты
  // уже покинуты, но всё ещё лежат в снятом теле. Межвкладочное завышение
  // (тот же чат покинули в другой вкладке) остаётся известным
  // ограничением: список мы не перечитываем.
  var sentInDoc = Object.create(null);

  // CLN-06 (только наблюдение, на вердикты не влияет): признак чата мог
  // быть найден по ресурсам, накопленным с ДРУГИХ страниц — на разбираемой
  // странице ключа чата нет. Это легально (сервер кладёт ресурс туда, где
  // посчитал), и поведение не меняется: чат покидается по накопленному
  // скану. Устаревание такого снимка — принятый риск, поэтому для DEBUG
  // считаем подобные вердикты отдельно.
  function verdictFromEarlierPages(data, item) {
    var res = (data && data.resources && typeof data.resources === 'object')
      ? data.resources : null;
    // на этой странице ресурсов нет вовсе — вердикт точно не по ней
    if (!res) return true;
    var own = (item && item.resources && typeof item.resources === 'object')
      ? item.resources : {};
    var kinds = [['NEGOTIATION_TOPIC', 'negotiation_topics'],
                 ['VACANCY', 'vacancies']];
    for (var i = 0; i < kinds.length; i++) {
      var list = own[kinds[i][0]];
      if (!Array.isArray(list)) continue;
      var map = res[kinds[i][1]];
      if (!map || typeof map !== 'object') continue;
      for (var j = 0; j < list.length; j++) {
        if (Object.prototype.hasOwnProperty.call(map, list[j])) return false;
      }
    }
    return true;
  }

  // Что покидаем в этой пачке: вердикты по встроенному алгоритму + один и
  // тот же id не отправляем дважды (applied сервер считает один раз, и
  // дубли разъехались бы с ответом). CLN-01: разбор страницы делает только
  // V.parseListPage в runBatch — сюда приходит уже проверенный parsed.
  function collectLeaveIds(data, parsed) {
    V.accumulatePage(scan, data);
    var items = parsed.items;
    var chats = V.buildChats(items, scan.resources, scan.displayInfo);
    // сопоставление чата с элементом страницы — нужно только счётчику CLN-06
    var itemById = Object.create(null);
    items.forEach(function (it) {
      var oit = /** @type {{id: *}} */ (it);
      if (oit && oit.id !== null && oit.id !== undefined) {
        itemById[String(oit.id)] = oit;
      }
    });
    var ids = [];
    var blocked = 0;
    var stale = 0;
    chats.forEach(function (c) {
      if (!c.reasons.length) return;
      if (verdictFromEarlierPages(data, itemById[c.id])) stale++;
      // признак есть, а операции покидания нет — считаем и молчим: не
      // отправляем, но и не теряем из виду (это «заблокированные», не ошибка)
      if (!c.canLeave) { blocked++; return; }
      // CLN-03: этот id уже уходил в этом документе — не отправляем второй раз
      if (sentInDoc[c.id]) return;
      if (ids.indexOf(c.id) === -1) ids.push(c.id);
    });
    if (stale) dbg('вердиктов по накопленным ранее ресурсам: ' + stale);
    return { items: items, ids: ids, blocked: blocked };
  }

  // Сколько id не ушло — единая формула, как у сайта (docs/bulk-leave.md
  // §4.2): unprocessedCount = всего − applied − rejected. Без обрыва
  // необработанных нет вовсе. Факт обрыва — res.stopped, а не текст ошибки:
  // текст мог оказаться пустым, и тогда «ещё M» обязано остаться.
  function notSentCount(total, res) {
    if (!res.stopped) return 0;
    return Math.max(0, total - res.applied - res.rejected);
  }

  // Хвост красной плашки при обрыве. Двоеточие ставим только когда есть что
  // сказать: без текста — «; остановлено», а не «; остановлено: » и тем более
  // не «; остановлено: null».
  function stopNote(res, total) {
    var rest = notSentCount(total, res);
    return '; остановлено' + (res.error ? ': ' + res.error : '') + (rest
      ? '; ещё ' + rest + ' ' +
        V.plural(rest, 'чат не отправлен', 'чата не отправлено', 'чатов не отправлено')
      : '');
  }

  // Начало жёлтой плашки и аварийной плашки: та же грамматика, что у
  // stopNote, только «остановлено» открывает строку.
  function stopHeadline(errorText) {
    return 'покидание остановлено' + (errorText ? ': ' + errorText : '');
  }

  // Хвост жёлтой плашки: «, ещё M чатов не отправлено» — только при M > 0.
  function notSentTail(rest) {
    return rest
      ? ', ещё ' + rest + ' ' +
        V.plural(rest, 'чат не отправлен', 'чата не отправлено', 'чатов не отправлено')
      : '';
  }

  // Единственное место, где пачка считается законченной: running снимается
  // и очередь двигается дальше — при успехе, при ошибке сети и при ошибке
  // разбора. Пока выход был разбросан по веткам, любая непойманная ошибка
  // оставляла running === true, и очередь не двигалась до перезагрузки.
  function finishBatch() {
    running = false;
    if (pending.length) runBatch(pending.shift());
  }

  // Обработка одной пачки: вердикты — по встроенному алгоритму
  // (verdicts.js), покидание — POST /chatik/api/bulk/leave, и ровно
  // одна плашка на пачку.
  //
  // CLN-02: вся синхронная часть обёрнута в try/catch, а асинхронный выход
  // идёт через .then(finishBatch, finishBatch). Так finishBatch остаётся
  // единственной точкой снятия running для ЛЮБОГО пути: успех, отказ
  // сервера, ошибка сети, непойманное исключение в разборе или в плашке.
  function runBatch(data) {
    running = true;
    try {
      runBatchBody(data);
    } catch (e) {
      // «не уверен» в худшем смысле: пачку не разобрать или плашку не
      // показать — чаты не трогаем, плашку не показываем, очередь не встаёт
      var why = errText(e);
      console.warn(LOG + 'пачка не обработана' + (why ? ': ' + why : ''));
      finishBatch();
    }
  }

  function runBatchBody(data) {
    // CLN-01: форму страницы разбирает только V.parseListPage; ok:false —
    // это «не уверен»: чаты не трогаем, плашку не показываем вовсе
    var parsed = V.parseListPage(data);
    // сравнение именно с false, а не !parsed.ok: без strictNullChecks TS
    // не сужает объединение по проверке истинности и не пропускает
    // parsed.reason; parseListPage всегда возвращает ok === true|false,
    // так что проверка равносильна
    if (parsed.ok === false) {
      console.warn(LOG + 'пачка не разобрана: ' + parsed.reason);
      finishBatch();
      return;
    }

    var picked = collectLeaveIds(data, parsed);
    var found = parsed.found;
    dbg('пачка: чатов в ответе ' + picked.items.length +
      (found ? ' из ' + found : '') + ', к покиданию ' + picked.ids.length +
      ', с признаком, но без LEAVE_CHAT: ' + picked.blocked);

    if (!picked.ids.length) {
      // чатов для покидания нет — единственная допустимая здесь плашка;
      // сюда доходит только ok:true («посмотрели и не нашли»), при
      // ok:false зелёной плашки не бывает в принципе
      toast(V.NO_CHATS_MESSAGE, 'ok');
      finishBatch();
      return;
    }

    leaveChats(picked.ids).then(function (res) {
      var rest = notSentCount(picked.ids.length, res);
      if (res.stopped) {
        console.warn(LOG + 'покидание прервано' + (res.error ? ': ' + res.error : '') +
          ' (принято ' + res.applied + ', отклонено ' + res.rejected +
          ', не отправлено ' + rest + ')');
      }
      // Единственная плашка после обработки пачки. Прерывание видно всегда:
      // applied — только то, что ушло до обрыва, и зелёная плашка скрыла бы
      // несделанную половину работы.
      // stopNote добавляем только по факту обрыва: раньше вызов был
      // безусловным, и при успешном покидании к «Покинуто N чатов»
      // приклеивалось «; остановлено: null» (res.error был null).
      if (res.applied > 0) {
        console.log(LOG + 'Покинуто ' + res.applied + ' ' +
          V.plural(res.applied, 'чат', 'чата', 'чатов') +
          (res.rejected ? ' (отклонено сервером: ' + res.rejected + ')' : '') +
          (res.stopped ? stopNote(res, picked.ids.length) : ''));
        toast(V.leftMessage(res.applied) +
          (res.stopped ? stopNote(res, picked.ids.length) : ''), 'left');
      } else if (res.stopped) {
        toast(stopHeadline(res.error) + '; ни один чат не покинут' +
          notSentTail(rest), 'warn');
      } else if (res.rejected > 0) {
        // сервер ответил 200 и не принял ни одного чата
        toast('сервер отклонил ' + res.rejected + ' ' +
          V.plural(res.rejected, 'чат', 'чата', 'чатов'), 'warn');
      } else if (res.sentChunks > 0) {
        // чанк ушёл, но в ответе нет ни applied, ни rejected, ни ошибки
        toast('непонятный ответ покидания, проверьте список', 'warn');
      } else {
        // ни одного чанка не отправлялось — leaveChats так не умеет, но
        // зелёная плашка остаётся единственным честным вариантом
        toast(V.NO_CHATS_MESSAGE, 'ok');
      }
    }, function (e) {
      // leaveChats не должен бросать (он всё ловит сам), но и тут выход
      // один: без него плашка осталась бы не показанной навсегда
      var why = errText(e);
      console.warn(LOG + 'покидание не удалось' + (why ? ': ' + why : ''));
      toast(stopHeadline(why), 'warn');
    }).then(finishBatch, finishBatch);
  }

  /* ------------------------------------------------------------------ */
  /* поводы: активность списка                                           */
  /* ------------------------------------------------------------------ */

  // Единственный свой запрос к списку — первичный fetch при загрузке
  // страницы (maybeMakeInitRequest), и он намеренно пропускается через
  // тот же hookFetch — его ответ обрабатывается как обычная пачка.
  // Поэтому любой GET к /chatik/api/chats обрабатывается одинаково.
  // Перехват работает только в "world": "MAIN".
  function isListRequest(url, method) {
    if (!url) return false;
    if ((method || 'GET').toUpperCase() !== 'GET') return false;
    var path;
    try {
      // сравниваем путь, а не подстроку: иначе под правило попадал любой
      // запрос, у которого этот путь затесался в query
      // (/?back=%2Fchatik%2Fapi%2Fchats), и мы зря клонировали и парсили
      // чужие ответы
      path = new URL(String(url), location.href).pathname;
    } catch (e) {
      // адрес не разобран — не угадываем: это не наш запрос
      return false;
    }
    return path === LIST_PATH;
  }

  function isChatPage() {
    return /^\/chat(\/|$)/.test(location.pathname);
  }

  // Состояние обработки пачек. pending — очередь перехваченных
  // ответов, пришедших, пока обработка текущей ещё шла (обрабатываются
  // одна за другой, по мере её окончания); running — прямо сейчас
  // идёт обработка очередной пачки.
  var pending = [];
  var running = false;
  // ARCH-17: флаг «о переполнении очереди предупредили» — один warn на документ
  var pendingOverflowWarned = false;

  /* ------------------------------------------------------------------ */
  /* первичная загрузка: если первая пачка не перехватилась               */
  /* ------------------------------------------------------------------ */

  // Сколько ответов списка реально перехвачено (2xx). Если после загрузки
  // страницы ноль — ни один хук не видел списка, значит первая пачка пришла
  // не через XHR/fetch, и делаем один свой fetch. Считать обработанные
  // пачки для этого нельзя: первая пачка могла быть перехвачена, но не
  // обработана (запрос не со страницы чатов, нечитаемое тело) — и тогда
  // первичный fetch был бы просто вторым таким же запросом.
  var listResponsesSeen = 0;
  var initRequestMade = false;

  function maybeMakeInitRequest() {
    if (initRequestMade) return;
    initRequestMade = true;
    if (!isChatPage() || listResponsesSeen > 0) return;
    // Делаем свой fetch — он пойдёт через обёрнутый hookFetch и будет
    // обработан как обычная пачка (processBatch → runBatch).
    dbg('первичная пачка: ни одного перехваченного ответа — делаем свой fetch');
    window.fetch(listUrl(), { credentials: 'include' })
      .catch(function () {});  // ошибка — не страшно, следующая XHR-пачка догонит
  }

  /* ------------------------------------------------------------------ */
  /* перехват запросов списка сайтом (main-world)                        */
  /* ------------------------------------------------------------------ */

  // Сайт ходит за списком через XMLHttpRequest. Ответ читаем прямо из
  // перехваченного XHR (xhr.responseText) — без повторного запроса;
  // нечитаемое тело — пропуск, как «не уверен».
  function hookXHR() {
    var proto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (!proto || proto.__hhHooked) return;
    var open = proto.open, send = proto.send;
    proto.open = function (method, url) {
      this.__hhListRequest = isListRequest(url, method);
      return open.apply(this, arguments);
    };
    proto.send = function () {
      if (this.__hhListRequest) {
        var xhr = this;
        // Страницность берём сейчас, в момент send: к ответу путь
        // уже может смениться
        var onChatPage = isChatPage();
        // CLN-10: слушатель одноразовый — при повторном open/send того же
        // xhr старый обработчик не должен второй раз обработать пачку
        xhr.addEventListener('load', function () {
          // диагностика: фиксируем КАЖДЫЙ перехваченный GET списка и его
          // статус — видно, пришёл ли первый запрос и с каким кодом
          dbg('xhr список: ' + tag(xhr.responseURL || '') +
            ', статус ' + xhr.status);
          if (xhr.status < 200 || xhr.status >= 300) {
            // не 2xx — «не уверен»: тело не читаем, пачка не
            // обрабатывается
            dbg('пропуск: статус ' + xhr.status + ' вне 200-299');
            return;
          }
          // ответ списка перехвачен — первичный fetch больше не нужен
          listResponsesSeen++;
          var data = null;
          try {
            data = JSON.parse(xhr.responseText);
          } catch (e) {
            // тело не читается как JSON — «не уверен»: пачка не
            // обрабатывается, ничего не сломано
            dbg('ответ списка не читается как JSON — пропуск');
            return;
          }
          // Страницность берётся из момента send: к ответу путь уже
          // мог смениться
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            data.__hhOnChatPage = onChatPage;
          }
          processBatch(data);
        }, { once: true });
      }
      return send.apply(this, arguments);
    };
    proto.__hhHooked = true;
  }

  // Перехват fetch — на случай, если сайт когда-нибудь сменит транспорт,
  // и для собственного первичного fetch (см. maybeMakeInitRequest).
  // Тело ответа берём из памяти (r.clone().json()) — это не сетевой вызов;
  // оригинальный ответ возвращаем сайту как есть, ничего не дожидаясь.
  // Свой fetch (первичная загрузка) намеренно пропускается через этот
  // же перехват — так он попадает в стандартную процедуру обработки.
  function hookFetch() {
    if (typeof window.fetch !== 'function' || window.fetch.__hhHooked) return;
    var orig = window.fetch;
    var wrapped = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url);
      var method = (init && init.method) || (input && input.method) || 'GET';
      // Страницность берём в момент вызова: к ответу путь уже мог
      // смениться
      var onChatPage = isChatPage();
      var p = orig.apply(this, arguments);
      if (isListRequest(url, method)) {
        p.then(function (r) {
          // диагностика: фиксируем fetch-ответ списка и его статус
          dbg('fetch списка: ' + tag(url || '') +
            ', статус ' + (r && r.status));
          // не 2xx — «не уверен»
          if (!r || !r.ok) {
            dbg('пропуск (fetch): ' + (r ? 'статус ' + r.status : 'нет ответа'));
            return;
          }
          // ответ списка перехвачен — первичный fetch больше не нужен
          listResponsesSeen++;
          r.clone().json().then(function (data) {
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              data.__hhOnChatPage = onChatPage;
            }
            processBatch(data);
          }, function () {
            // не читается как JSON — «не уверен»: пачка не
            // обрабатывается, ничего не сломано
            dbg('ответ списка не читается как JSON — пропуск');
          });
        }, function () {});
      }
      return p;
    };
    wrapped.__hhHooked = true;
    window.fetch = wrapped;
  }

  /* ------------------------------------------------------------------ */
  /* запуск перехвата                                                     */
  /* ------------------------------------------------------------------ */

  dbg('запуск: ' +
    (typeof window.chrome !== 'undefined' && window.chrome.runtime && window.chrome.runtime.id
      ? 'изолированный мир' : 'главный мир') +
    ', путь ' + location.pathname);
  hookXHR();
  hookFetch();

  // Если первая пачка загружается не через XHR/fetch, а через SSR или
  // иной механизм, хуки её не перехватят. Ставим отложенный fetch.
  if (isChatPage()) {
    dbg('на странице чатов — запланирован первичный fetch списка');
    var scheduleInit = function () {
      setTimeout(maybeMakeInitRequest, 500);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scheduleInit, { once: true });
    } else {
      scheduleInit();
    }
  } else {
    initRequestMade = true;  // не на странице чатов — запрос не нужен
  }
})();
