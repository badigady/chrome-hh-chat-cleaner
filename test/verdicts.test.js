/* Тесты признаков — на обезличенных выдержках из настоящих ответов hh.ru
 * (test/fixtures/live.json).
 *
 * Запуск:  node test/verdicts.test.js
 *
 * Данные в фикстурах сняты с живого аккаунта 2026-10-09; форма ответа
 * перенесена дословно, а идентификаторы и названия вакансий/компаний
 * заменены на синтетические той же формы (реальные данные аккаунта в
 * публичный репозиторий не попадают). Форма 2026-12 (status.archived)
 * сверена на живом аккаунте 2026-12-07 и добавлена синтетикой той же
 * формы. Синтетика появляется только там, где помечена явно: это случаи,
 * которых на том аккаунте не случилось, и подобрать их можно лишь
 * конструированием вида ответа, а не записью.
 *
 * Расширение работает по двум признакам — отказ и вакансия в архиве — и
 * только по элементам списка с type === "NEGOTIATION". Оба правила здесь и
 * проверяются. Первый тест — регрессия на ошибку, из-за которой расширение
 * падало: reasons вычислялся в двух местах, и чат с признаком получал
 * undefined, на чём всё умирало (undefined.length).
 */
'use strict';

const assert = require('assert');
const path = require('path');

const V = require(path.join(__dirname, '..', 'src', 'verdicts.js'));
const FX = require(path.join(__dirname, 'fixtures', 'live.json'));

let passed = 0;
const failed = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    failed.push({ name, e });
    console.log('FAIL  ' + name + '\n        ' + (e && e.message));
  }
}

const items = Object.keys(FX.listItems).map(k => FX.listItems[k]);
const info = {};
Object.keys(FX.listItems).forEach(k => {
  if (FX.listItems[k]._display) info[k] = FX.listItems[k]._display;
});

function reasonsOf(id) {
  return V.buildChats([FX.listItems[id]], FX.resources, info)[0].reasons;
}

console.log('\nрегрессия');

test('у каждой записи reasons есть всегда — падение на undefined.length', () => {
  const chats = V.buildChats(items, FX.resources, info);
  for (const c of chats) {
    assert.ok(Array.isArray(c.reasons),
      'у чата ' + c.id + ' reasons не массив: ' + c.reasons);
  }
});

test('чатов с признаком ровно 3 — на них можно читать reasons.length', () => {
  const chats = V.buildChats(items, FX.resources, info);
  const found = chats.filter(c => c.reasons.length > 0);
  assert.strictEqual(found.length, 3, 'найдено ' + found.length + ', ожидалось 3');
});

console.log('\nрассматриваем только NEGOTIATION');

test('isNegotiation: NEGOTIATION — да, COMMON и SUPPORT — нет', () => {
  assert.strictEqual(V.isNegotiation({ type: 'NEGOTIATION' }), true);
  assert.strictEqual(V.isNegotiation({ type: 'COMMON' }), false);
  assert.strictEqual(V.isNegotiation({ type: 'SUPPORT' }), false);
  assert.strictEqual(V.isNegotiation({}), false, 'без type — не рассматриваем');
  assert.strictEqual(V.isNegotiation(null), false);
});

test('в сборку попадают только отклики: COMMON и SUPPORT отсеяны', () => {
  const chats = V.buildChats(items, FX.resources, info);
  const ids = chats.map(c => c.id);
  assert.strictEqual(chats.length, 5, 'записей: ' + chats.length + ', ожидалось 5');
  assert.ok(ids.indexOf('5000000006') === -1, 'COMMON попал в обработку');
  assert.ok(ids.indexOf('5000000007') === -1, 'SUPPORT попал в обработку');
  assert.ok(ids.indexOf('5000000002') !== -1, 'отклик потерялся');
});

test('COMMON с операцией LEAVE_CHAT всё равно не рассматривается', () => {
  // у COMMON 5000000006 LEAVE_CHAT есть — и всё равно не обрабатываем
  assert.strictEqual(V.canLeave(FX.listItems['5000000006']), true);
  assert.deepStrictEqual(
    V.buildChats([FX.listItems['5000000006']], FX.resources, info).length, 0);
});

console.log('\nпризнак 1 — отказ');

test('DISCARD определяется', () => {
  assert.deepStrictEqual(reasonsOf('5000000001'), ['отказ']);
  assert.deepStrictEqual(reasonsOf('5000000002'), ['отказ']);
});

test('RESPONSE отказом не считается', () => {
  assert.deepStrictEqual(reasonsOf('5000000004'), []);
  assert.deepStrictEqual(reasonsOf('5000000005'), []);
});

console.log('\nпризнак 2 — вакансия в архиве');

test('наличие ключа archived ловит архивный чат', () => {
  assert.deepStrictEqual(reasonsOf('5000000003'), ['вакансия в архиве']);
});

test('отказ и архив на одном чате дают оба признака', () => {
  // синтетика вида ответа: тот же элемент списка, но ссылки на обе темы
  // и обе вакансии. Форма — из фикстуры, значения — из фикстуры.
  const item = {
    id: 'X', type: 'NEGOTIATION', currentParticipantId: '10000001',
    resources: { NEGOTIATION_TOPIC: ['6000000001'], VACANCY: ['700000003'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  const r = V.listReasons(item, FX.resources);
  assert.deepStrictEqual(r.sort(), ['вакансия в архиве', 'отказ']);
});

test('closedForApplicants игнорируется — это прокси, давал 26 ложных', () => {
  // Наблюдалось на живых данных 2026-10-09: у 26 вакансий
  // closedForApplicants === true при этом ключа archived нет и по
  // мобильному archived === false. Строим ровно такую вакансию.
  const vac = Object.assign({}, FX.resources.vacancies['700000004'],
    { vacancyId: 999, closedForApplicants: true });
  const resources = { vacancies: { '999': vac } };
  const item = {
    id: 'Y', type: 'NEGOTIATION', currentParticipantId: '10000001',
    resources: { VACANCY: ['999'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, resources), []);
});

test('незнакомая форма archived → «не уверен», чат не трогаем', () => {
  // Формы значения, отличной от наблюдённой, быть не должно: правило
  // ровно «ключ есть». Значение true вместо обёртки не проверено на живых.
  const vac = Object.assign({}, FX.resources.vacancies['700000003'],
    { vacancyId: 998, archived: true });
  const item = {
    id: 'Z', type: 'NEGOTIATION', currentParticipantId: '10000001',
    resources: { VACANCY: ['998'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, { vacancies: { '998': vac } }), []);
});

console.log('\nпрочее');

test('LEAVE_CHAT есть у всех проверенных откликов', () => {
  V.buildChats(items, FX.resources, info).forEach(it =>
    assert.strictEqual(it.canLeave, true, 'чат ' + it.id));
});

test('без LEAVE_CHAT чат помечается непокидаемым', () => {
  assert.strictEqual(V.canLeave({ operations: { allowed: ['DISABLE_NOTIFICATIONS'] } }), false);
  // SUPPORT 5000000007: LEAVE_CHAT у него нет
  assert.strictEqual(V.canLeave(FX.listItems['5000000007']), false);
});

test('ответ /bulk/leave: applied — массив id (боевой POST 2026-10-09)', () => {
  const b = FX.bulkLeaveResponse.body;
  assert.ok(Array.isArray(b.applied), 'applied не массив');
  assert.ok(Array.isArray(b.rejected), 'rejected не массив');
});

console.log('\nрегрессия на слияние ресурсов по страницам');

test('признак находится, даже если его ресурсы лежали на первой странице', () => {
  // Дефект, найденный приёмкой 2026-10-09: ресурсы каждой страницы
  // перезаписывались следующей страницей, поэтому в решение попадали
  // ресурсы ТОЛЬКО последней страницы — около 15 записей из 915.
  // Признаки молчали, чистка ничего не находила.
  const scan = V.newScan();
  V.accumulatePage(scan, {
    resources: {
      negotiation_topics: { '6000000002': { currentApplicantState: 'DISCARD' } },
      vacancies: { '700000003': { archived: { '@hidden': false } } },
    },
    chatsDisplayInfo: { '5000000002': { title: 'Первый', subtitle: 'Компания' } },
  });
  // последняя страница обхода — пустая по смыслу
  V.accumulatePage(scan, {
    resources: { negotiation_topics: {}, vacancies: {} },
    chatsDisplayInfo: {},
  });

  const item = {
    id: '5000000002', type: 'NEGOTIATION', currentParticipantId: '10000001',
    resources: { NEGOTIATION_TOPIC: ['6000000002'], VACANCY: ['700000003'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  const chats = V.buildChats([item], scan.resources, scan.displayInfo);
  assert.deepStrictEqual(chats[0].reasons.sort(), ['вакансия в архиве', 'отказ']);
  assert.strictEqual(chats[0].title, 'Первый', 'заголовок потерялся при слиянии');
});

test('без слияния признаки не находятся — это и был наблюдавшийся провал', () => {
  // Проверка самого предположения: если бы ресурсы брались только с
  // последней страницы, находок не было бы. Объясняет, зачем нужен тест
  // выше, а не «страховка на всякий случай».
  const lastPageOnly = { negotiation_topics: {}, vacancies: {} };
  V.accumulatePage(
    { resources: lastPageOnly, displayInfo: {} },
    { resources: { negotiation_topics: {}, vacancies: {} }, chatsDisplayInfo: {} });

  const item = {
    id: '5000000002', type: 'NEGOTIATION',
    resources: { NEGOTIATION_TOPIC: ['6000000002'], VACANCY: ['700000003'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, lastPageOnly), []);
});

console.log('\nтексты плашки');

test('сообщение «чатов для покидания не нашлось» — фиксированный текст', () => {
  assert.strictEqual(V.NO_CHATS_MESSAGE, 'не найдено чатов для покидания');
});

test('склонение по числу: 1 чат, 3 чата, 5 чатов, 21 чат', () => {
  assert.strictEqual(V.plural(1, 'чат', 'чата', 'чатов'), 'чат');
  assert.strictEqual(V.plural(3, 'чат', 'чата', 'чатов'), 'чата');
  assert.strictEqual(V.plural(5, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(11, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(21, 'чат', 'чата', 'чатов'), 'чат');
  assert.strictEqual(V.plural(22, 'чат', 'чата', 'чатов'), 'чата');
});

test('сообщение о покидании согласует число', () => {
  assert.strictEqual(V.leftMessage(1), 'Покинуто 1 чат');
  assert.strictEqual(V.leftMessage(3), 'Покинуто 3 чата');
  assert.strictEqual(V.leftMessage(5), 'Покинуто 5 чатов');
  assert.strictEqual(V.leftMessage(21), 'Покинуто 21 чат');
});

/* ── VRD-01: незнакомая форма archived не обнуляет уверенность по чату ── */

// синтетика вида ответа: чат с двумя вакансиями, у первой форма значения
// archived, которой на живых данных не наблюдалось
function vacWithArchivedShape(shape) {
  return Object.assign({}, FX.resources.vacancies['700000004'], { archived: shape });
}

function itemWithVacancies(vacKeys) {
  return {
    id: 'W', type: 'NEGOTIATION', currentParticipantId: '10000001',
    resources: { VACANCY: vacKeys },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
}

console.log('\nпризнак 2 — незнакомая форма не слепит остальные вакансии');

test('незнакомая форма первой вакансии не мешает увидеть архив у второй', () => {
  const resources = {
    vacancies: {
      '997': vacWithArchivedShape(true),
      '700000003': FX.resources.vacancies['700000003'],
    },
  };
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['997', '700000003']), resources),
    ['вакансия в архиве'], 'порядок unknown → known ослепил чат');
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000003', '997']), resources),
    ['вакансия в архиве'], 'порядок known → unknown ослепил чат');
});

test('две незнакомые формы archived — по-прежнему «не уверен»', () => {
  const resources = {
    vacancies: { '996': vacWithArchivedShape(true), '997': vacWithArchivedShape('да') },
  };
  assert.deepStrictEqual(V.listReasons(itemWithVacancies(['996', '997']), resources), []);
});

/* ── форма 2026-12: status.archived === true ─────────────────────────── */

console.log('\nпризнак 2 — форма 2026-12 (status.archived)');

test('status.archived === true ловит архивный чат — форма 2026-12', () => {
  // Живая сверка 2026-12-07: archived булев у всех 2177 вакансий;
  // у архивного чата в шапке «Вакансия в архиве».
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000006']), FX.resources),
    ['вакансия в архиве']);
});

test('status.archived === false — не архив', () => {
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000007']), FX.resources), []);
});

test('status.archived не булев — «не уверен», другие вакансии проверяются', () => {
  const unknown = Object.assign({}, FX.resources.vacancies['700000007'], {
    status: { archived: { '@hidden': true } },
  });
  const resources = {
    vacancies: { '995': unknown, '700000006': FX.resources.vacancies['700000006'] },
  };
  assert.deepStrictEqual(V.listReasons(itemWithVacancies(['995']), resources), [],
    'незнакомое значение стало признаком');
  assert.deepStrictEqual(V.listReasons(itemWithVacancies(['995', '700000006']), resources),
    ['вакансия в архиве'], 'незнакомая вакансия ослепила вторую');
});

test('status не объект — «не уверен», не бросает', () => {
  const bad = Object.assign({}, FX.resources.vacancies['700000004'], {
    status: 'archived',
  });
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['994']), { vacancies: { '994': bad } }), []);
});

test('buildChats: чат с status.archived получает признак и допускает покидание', () => {
  const item = {
    id: 5000000008, type: 'NEGOTIATION', currentParticipantId: 10000001,
    resources: { NEGOTIATION_TOPIC: [6000000003], VACANCY: [700000006] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  const chats = V.buildChats([item], FX.resources, {});
  assert.strictEqual(chats.length, 1);
  assert.deepStrictEqual(chats[0].reasons, ['вакансия в архиве']);
  assert.strictEqual(chats[0].canLeave, true);
});

/* ── признак 3: переписка отключена (2026-12) ────────────────────────── */

console.log('\nпризнак 3 — переписка отключена');

test('chatWritePossibility === "DISABLED" ловит отключённую переписку', () => {
  // Живая сверка 2026-12-07: 69 вакансий из 1311; в шапке чата
  // «Работодатель отключил переписку по данной вакансии».
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000008']), FX.resources),
    ['переписка отключена']);
});

test('ENABLED_AFTER_INVITATION — переписка есть, чат не трогаем', () => {
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000007']), FX.resources), []);
});

test('незнакомое значение chatWritePossibility — «не уверен»', () => {
  assert.deepStrictEqual(
    V.listReasons(itemWithVacancies(['700000009']), FX.resources), []);
});

test('архив и отключённая переписка дают оба признака', () => {
  const reasons = V.listReasons(itemWithVacancies(['700000006', '700000008']), FX.resources);
  assert.deepStrictEqual(reasons.sort(), ['вакансия в архиве', 'переписка отключена']);
});

test('buildChats: отключённая переписка даёт признак и допускает покидание', () => {
  const item = {
    id: 5000000009, type: 'NEGOTIATION', currentParticipantId: 10000001,
    resources: { NEGOTIATION_TOPIC: [6000000003], VACANCY: [700000008] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  const chats = V.buildChats([item], FX.resources, {});
  assert.strictEqual(chats.length, 1);
  assert.deepStrictEqual(chats[0].reasons, ['переписка отключена']);
  assert.strictEqual(chats[0].canLeave, true);
});

/* ── VRD-02: мусорный id не должен доходить до POST ──────────────────── */

function negotiation(extra) {
  return Object.assign({ type: 'NEGOTIATION', operations: { allowed: ['LEAVE_CHAT'] } }, extra);
}

console.log('\nid элемента списка');

test('id нет / null / пустая строка / булев / объектный / бесконечный — записей нет', () => {
  const bad = [
    negotiation({}), negotiation({ id: null }), negotiation({ id: '' }),
    negotiation({ id: true }), negotiation({ id: false }), negotiation({ id: {} }),
    negotiation({ id: [] }), negotiation({ id: NaN }),
    negotiation({ id: Infinity }), negotiation({ id: -Infinity }),
  ];
  assert.deepStrictEqual(V.buildChats(bad, FX.resources, info), [],
    'запись с мусорным id дошла бы до POST /bulk/leave');
});

test('id:0 — валидный id, запись остаётся', () => {
  const chats = V.buildChats([negotiation({ id: 0 })], {}, {});
  assert.strictEqual(chats.length, 1, 'нулевой id отбракован');
  assert.strictEqual(chats[0].id, '0');
  assert.deepStrictEqual(chats[0].reasons, [], 'у новой записи reasons должен быть массивом');
});

test('числовые id из API проходят через String без потерь', () => {
  assert.strictEqual(typeof FX.listItems['5000000001'].id, 'number',
    'в фикстуре id обязан быть числом — это форма API');
  const chats = V.buildChats([FX.listItems['5000000001']], FX.resources, info);
  assert.strictEqual(chats[0].id, '5000000001');
  assert.deepStrictEqual(chats[0].reasons, ['отказ']);
  assert.strictEqual(chats[0].title, 'Должность A', 'displayInfo по числовому id не нашёлся');
});

/* ── VRD-03: canLeave только по массиву allowed ──────────────────────── */

console.log('\nразрешение покидать');

test('allowed не массив — false и без исключения', () => {
  assert.doesNotThrow(() => {
    assert.strictEqual(V.canLeave({ operations: { allowed: 'LEAVE_CHAT' } }), false,
      'строка «LEAVE_CHAT» — не разрешение');
    assert.strictEqual(V.canLeave({ operations: { allowed: 'FORBID_LEAVE_CHAT' } }), false,
      'подстрока LEAVE_CHAT в другом имени — не разрешение');
    assert.strictEqual(V.canLeave({ operations: { allowed: { 0: 'LEAVE_CHAT' } } }), false,
      'объект вместо массива — не разрешение');
    assert.strictEqual(V.canLeave({ operations: {} }), false);
    assert.strictEqual(V.canLeave({}), false);
    assert.strictEqual(V.canLeave(null), false);
  });
  assert.strictEqual(V.canLeave({ operations: { allowed: ['LEAVE_CHAT'] } }), true);
  assert.strictEqual(V.canLeave({ operations: { allowed: [] } }), false);
});

/* ── VRD-04: ссылки на ресурсы — только массив ───────────────────────── */

console.log('\nссылки на ресурсы');

test('NEGOTIATION_TOPIC строкой — не перебираем по символам', () => {
  // Синтетика вида ответа: ключ из одной буквы, на который наткнулся бы
  // посимвольный перебор строки 'DISCARD' — старый код давал здесь «отказ».
  const resources = { negotiation_topics: { 'D': { currentApplicantState: 'DISCARD' } } };
  const item = {
    id: 'S', type: 'NEGOTIATION',
    resources: { NEGOTIATION_TOPIC: 'DISCARD', VACANCY: '700000003' },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, resources), [],
    'строка перебралась по символам');
  assert.deepStrictEqual(V.listReasons(item, FX.resources), []);
});

/* ── SEC-07: ключи из ответа сервера не портят словари ───────────────── */

console.log('\nсловари накопителя');

test('карты скана — без прототипа, и has() их читает', () => {
  const scan = V.newScan();
  assert.strictEqual(Object.getPrototypeOf(scan.resources.negotiation_topics), null);
  assert.strictEqual(Object.getPrototypeOf(scan.resources.vacancies), null);
  assert.strictEqual(Object.getPrototypeOf(scan.displayInfo), null);
  V.accumulatePage(scan, {
    resources: { vacancies: { '700000003': { archived: { '@hidden': false } } } },
  });
  assert.deepStrictEqual(V.listReasons(itemWithVacancies(['700000003']), scan.resources),
    ['вакансия в архиве'], 'has() не увидел поле карты без прототипа');
});

test('служебные имена вместо id не дают ложных признаков', () => {
  const scan = V.newScan();
  V.accumulatePage(scan, { resources: { negotiation_topics: {}, vacancies: {} } });
  const item = {
    id: 'P', type: 'NEGOTIATION',
    resources: {
      NEGOTIATION_TOPIC: ['constructor', 'toString', 'prototype'],
      VACANCY: ['constructor', 'hasOwnProperty'],
    },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, scan.resources), []);
});

test('__proto__ в ресурсах страницы не попадает ни в скан, ни в Object.prototype', () => {
  // Именно так выглядит разобранное тело ответа: __proto__ — собственное
  // поле (JSON.parse создаёт его полем, а не установкой прототипа).
  const page = JSON.parse('{"resources":{"negotiation_topics":{"__proto__":' +
    '{"6000000009":{"currentApplicantState":"DISCARD"}}}},' +
    '"chatsDisplayInfo":{"__proto__":{"5000000009":{"title":"Мусор"}}}}');
  const scan = V.newScan();
  V.accumulatePage(scan, page);

  assert.deepStrictEqual(Object.keys(scan.resources.negotiation_topics), [],
    '__proto__ просочился в карту тем');
  assert.deepStrictEqual(Object.keys(scan.displayInfo), [],
    '__proto__ просочился в displayInfo');
  assert.strictEqual(Object.getPrototypeOf(scan.resources.negotiation_topics), null,
    'карте тем поменяли прототип');

  const item = {
    id: '5000000009', type: 'NEGOTIATION',
    resources: { NEGOTIATION_TOPIC: ['6000000009'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  };
  assert.deepStrictEqual(V.listReasons(item, scan.resources), [],
    'признак родился из мусорного ключа');
  assert.strictEqual(V.buildChats([item], scan.resources, scan.displayInfo)[0].title, null,
    'заголовок подтянулся из мусорного прототипа');

  // и главное — глобальный Object.prototype остался чист
  assert.strictEqual({}.currentApplicantState, undefined);
  assert.strictEqual({}.title, undefined);
  assert.strictEqual(Object.getPrototypeOf({}), Object.prototype);
});

/* ── VRD-07: скан не алиасит объекты страницы ────────────────────────── */

console.log('\nнакопитель не делит объекты со страницей');

test('мутация объекта страницы после accumulatePage не меняет скан', () => {
  const page = {
    resources: {
      negotiation_topics: { '6000000002': { currentApplicantState: 'DISCARD' } },
      vacancies: { '700000003': { archived: { '@hidden': false } } },
    },
    chatsDisplayInfo: { '5000000002': { title: 'Первый', subtitle: 'Компания' } },
  };
  const scan = V.newScan();
  V.accumulatePage(scan, page);

  // «сервер» переписал свои объекты уже после накопления
  page.resources.negotiation_topics['6000000002'].currentApplicantState = 'RESPONSE';
  page.resources.vacancies['700000003'].archived = 'мусор';
  page.chatsDisplayInfo['5000000002'].title = 'Подменён';

  const chats = V.buildChats([{
    id: '5000000002', type: 'NEGOTIATION',
    resources: { NEGOTIATION_TOPIC: ['6000000002'], VACANCY: ['700000003'] },
    operations: { allowed: ['LEAVE_CHAT'] },
  }], scan.resources, scan.displayInfo);
  assert.deepStrictEqual(chats[0].reasons.sort(), ['вакансия в архиве', 'отказ'],
    'скан поехал за объектами страницы');
  assert.strictEqual(chats[0].title, 'Первый');
});

/* ── ARCH-01/ARCH-03: parseListPage ──────────────────────────────────── */

console.log('\nparseListPage — форма страницы списка');

test('экспортов ровно десять, прежние девять на месте и в прежнем порядке', () => {
  const expected = ['NO_CHATS_MESSAGE', 'plural', 'leftMessage', 'isNegotiation',
    'listReasons', 'canLeave', 'buildChats', 'newScan', 'accumulatePage', 'parseListPage'];
  assert.deepStrictEqual(Object.keys(V), expected);
  expected.forEach(k => assert.ok(V[k], 'пустой экспорт ' + k));
});

test('мусор вместо ответа — отказ с причиной, и ничего не бросает', () => {
  const garbage = [null, undefined, 0, 42, '', 'chats', true, [], [{ id: 1 }], function () {}];
  garbage.forEach((bad) => {
    let r;
    assert.doesNotThrow(() => { r = V.parseListPage(bad); }, 'бросило на ' + String(bad));
    assert.strictEqual(r.ok, false, 'не отказ на входе ' + String(bad));
    assert.strictEqual(r.reason, 'not-object', 'причина не та на входе ' + String(bad));
  });
});

test('нет chats или chats не объект — no-chats', () => {
  [{}, { chats: null }, { chats: [] }, { chats: 'x' }, { chats: 5 }, { chats: true }]
    .forEach((data) => {
      const r = V.parseListPage(data);
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.reason, 'no-chats', JSON.stringify(data));
    });
});

test('chats.items не массив — items-not-array', () => {
  [{ chats: {} }, { chats: { items: null } }, { chats: { items: {} } },
   { chats: { items: 'x' } }].forEach((data) => {
    const r = V.parseListPage(data);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'items-not-array', JSON.stringify(data));
  });
});

test('resources не объект или раздел не объект — resources-not-object', () => {
  [{ chats: { items: [] }, resources: 'x' },
   { chats: { items: [] }, resources: null },
   { chats: { items: [] }, resources: [] },
   { chats: { items: [] }, resources: { negotiation_topics: 'x' } },
   { chats: { items: [] }, resources: { negotiation_topics: null } },
   { chats: { items: [] }, resources: { vacancies: 7 } }].forEach((data) => {
    const r = V.parseListPage(data);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'resources-not-object', JSON.stringify(data));
  });
  // пустой resources — не ошибка: просто ни одного раздела не было
  const empty = V.parseListPage({ chats: { items: [] }, resources: {} });
  assert.strictEqual(empty.ok, true, 'пустой resources отвергнут');
  assert.strictEqual(empty.sections.vacancies, false);
});

test('chatsDisplayInfo не объект — display-not-object', () => {
  [{ chats: { items: [] }, chatsDisplayInfo: 'x' },
   { chats: { items: [] }, chatsDisplayInfo: [] },
   { chats: { items: [] }, chatsDisplayInfo: 1 }].forEach((data) => {
    const r = V.parseListPage(data);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'display-not-object', JSON.stringify(data));
  });
});

test('валидный конверт: items, found и sections', () => {
  const item = { id: 5000000001, type: 'NEGOTIATION' };
  const r = V.parseListPage({
    chats: { items: [item], found: 919 },
    resources: { negotiation_topics: {}, vacancies: {} },
    chatsDisplayInfo: {},
  });
  assert.strictEqual(r.ok, true, 'отказ: ' + r.reason);
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0], item, 'items подменён');
  assert.strictEqual(r.found, 919);
  assert.strictEqual(r.sections.negotiation_topics, true);
  assert.strictEqual(r.sections.vacancies, true);
  assert.strictEqual(r.sections.chatsDisplayInfo, true);
});

test('found: не число → null, 0 остаётся нулём', () => {
  const foundOf = (found, top) => V.parseListPage(Object.assign(
    { chats: { items: [], found: found } },
    top === undefined ? {} : { found: top })).found;
  assert.strictEqual(foundOf('919'), null, 'строка — не число');
  assert.strictEqual(foundOf(undefined), null, 'поля нет');
  assert.strictEqual(foundOf(NaN), null, 'NaN — не число');
  assert.strictEqual(foundOf(Infinity), null, 'бесконечность — не число');
  assert.strictEqual(foundOf(0), 0, 'ноль — законное значение счётчика');
  assert.strictEqual(foundOf(919), 919);
  // допуск размещения: у части ответов счётчик лежит на верхнем уровне
  assert.strictEqual(V.parseListPage({ chats: { items: [] }, found: 12 }).found, 12);
});

test('sections — что из разделов приходило на странице', () => {
  const onlyVac = V.parseListPage({ chats: { items: [] }, resources: { vacancies: {} } });
  assert.strictEqual(onlyVac.ok, true);
  assert.strictEqual(onlyVac.sections.negotiation_topics, false);
  assert.strictEqual(onlyVac.sections.vacancies, true);
  assert.strictEqual(onlyVac.sections.chatsDisplayInfo, false);

  const bare = V.parseListPage({ chats: { items: [] } });
  assert.strictEqual(bare.ok, true, 'страница без ресурсов отвергнута');
  assert.strictEqual(bare.sections.negotiation_topics, false);
  assert.strictEqual(bare.sections.vacancies, false);
  assert.strictEqual(bare.sections.chatsDisplayInfo, false);
});

test('round-trip: фикстурная страница проходит разбор и даёт те же вердикты', () => {
  const r = V.parseListPage({
    chats: { items: items, found: 7 },
    resources: FX.resources,
    chatsDisplayInfo: info,
  });
  assert.strictEqual(r.ok, true, 'фикстурная страница не разобралась: ' + r.reason);
  assert.strictEqual(r.found, 7);
  assert.strictEqual(r.sections.negotiation_topics, true);
  const chats = V.buildChats(r.items, FX.resources, info);
  assert.strictEqual(chats.length, 5, 'записей: ' + chats.length);
  assert.strictEqual(chats.filter(c => c.reasons.length > 0).length, 3);
});

/* ── VRD-06 + устойчивость accumulatePage ────────────────────────────── */

console.log('\naccumulatePage — устойчивость, идемпотентность, учёт разделов');

test('страница null, undefined или мусор — не бросает, накопитель пуст', () => {
  const scan = V.newScan();
  assert.doesNotThrow(() => V.accumulatePage(scan, null));
  assert.doesNotThrow(() => V.accumulatePage(scan, undefined));
  assert.doesNotThrow(() => V.accumulatePage(scan, 'мусор'));
  assert.doesNotThrow(() => V.accumulatePage(scan, []));
  assert.deepStrictEqual(Object.keys(scan.resources.negotiation_topics), []);
  assert.deepStrictEqual(Object.keys(scan.displayInfo), []);
  assert.strictEqual(scan.sections.negotiation_topics, false);
});

test('повтор той же страницы идемпотентен', () => {
  const page = {
    resources: {
      negotiation_topics: { '6000000001': { currentApplicantState: 'DISCARD' } },
      vacancies: { '700000003': { archived: { '@hidden': false } } },
    },
    chatsDisplayInfo: { '5000000001': { title: 'Должность A' } },
  };
  const scan = V.newScan();
  V.accumulatePage(scan, page);
  const once = JSON.stringify([scan.resources, scan.displayInfo, scan.sections]);
  V.accumulatePage(scan, page);
  assert.strictEqual(JSON.stringify([scan.resources, scan.displayInfo, scan.sections]),
    once, 'вторая та же страница изменила накопленное');
});

test('учёт разделов: флаг ставится один раз и не снимается', () => {
  const scan = V.newScan();
  assert.strictEqual(scan.sections.negotiation_topics, false);
  V.accumulatePage(scan, { resources: { negotiation_topics: {} } });
  assert.strictEqual(scan.sections.negotiation_topics, true);
  assert.strictEqual(scan.sections.vacancies, false);
  // страница вообще без resources — уже виденное не забывается
  V.accumulatePage(scan, { chatsDisplayInfo: { '1': { title: 'Т' } } });
  assert.strictEqual(scan.sections.negotiation_topics, true);
  assert.strictEqual(scan.sections.chatsDisplayInfo, true);
  assert.strictEqual(scan.sections.vacancies, false);
});

test('накопитель старого вида (без sections) не ломается', () => {
  // обратная совместимость сигнатуры accumulatePage(scan, page)
  const legacy = { resources: { negotiation_topics: {}, vacancies: {} }, displayInfo: {} };
  assert.doesNotThrow(() => V.accumulatePage(legacy, {
    resources: { negotiation_topics: { '6000000001': { currentApplicantState: 'DISCARD' } } },
  }));
  assert.strictEqual(legacy.sections.negotiation_topics, true);
  assert.strictEqual(Object.keys(legacy.resources.negotiation_topics).length, 1);
});

/* ── VRD-08: расширенная матрица склонения ───────────────────────────── */

console.log('\nсклонение — расширенная матрица');

test('склонение: 0, 111, 112, 120, 121, 122', () => {
  assert.strictEqual(V.plural(0, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(111, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(112, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(120, 'чат', 'чата', 'чатов'), 'чатов');
  assert.strictEqual(V.plural(121, 'чат', 'чата', 'чатов'), 'чат');
  assert.strictEqual(V.plural(122, 'чат', 'чата', 'чатов'), 'чата');
  assert.strictEqual(V.leftMessage(0), 'Покинуто 0 чатов');
  assert.strictEqual(V.leftMessage(111), 'Покинуто 111 чатов');
  assert.strictEqual(V.leftMessage(121), 'Покинуто 121 чат');
});

console.log('\nитог');
if (failed.length) {
  console.log(failed.length + ' провалено, ' + passed + ' пройдено\n');
  process.exit(1);
}
console.log(passed + ' пройдено\n');
