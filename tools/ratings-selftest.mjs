/**
 * Оценки глав — самопроверка логики без Foundry. Её зовёт tools/els-selftest.mjs.
 * Проверяются: перенос старых глав, итог главы по сессиям, правка критериев поверх голосов, шкала, строки.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "ratings");

export async function runRatingsTests(check) {
  const L = await import(pathToFileURL(join(root, "scripts/logic.mjs")).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const st = (overall, per, count = 2) => ({ count, overall, perCriterion: per });

  // Перенос глав до 1.7.12: глава была одной сессией
  const crit = ["Сюжет", "Бои"];
  const closed = L.migrateChapter({ id: "c1", number: 1, title: "А", createdAt: 5, status: "closed", criteria: crit, stats: st(8, { Сюжет: 9, Бои: 7 }), enc: "X" });
  check("оценки: закрытая старая глава → завершённая глава из одной сессии с тем же id",
    closed.status === "done" && closed.scale === 10 && closed.sessions.length === 1 && closed.sessions[0].id === "c1"
    && closed.sessions[0].status === "closed" && closed.sessions[0].enc === "X" && closed.sessions[0].number === 1 && !("enc" in closed) && !("stats" in closed), JSON.stringify(closed));
  const open = L.migrateChapter({ id: "c2", status: "open", criteria: crit, stats: st(null, {}, 0), enc: "Y" });
  check("оценки: открытая старая глава → идущая глава с открытой сессией", open.status === "active" && open.sessions[0]?.status === "open");
  const draft = L.migrateChapter({ id: "c3", status: "draft", criteria: crit, stats: st(null, {}, 0), enc: "Z" });
  check("оценки: черновик → идущая глава без сессий", draft.status === "active" && !draft.sessions.length);
  const emptyClosed = L.migrateChapter({ id: "c4", status: "closed", criteria: crit, stats: st(null, {}, 0), enc: "Z" });
  check("оценки: закрытая без голосов → идущая без сессий", emptyClosed.status === "active" && !emptyClosed.sessions.length);
  const legacy = L.migrateChapter({ id: "c5", status: "closed", criteria: crit, votes: { u: { scores: { Сюжет: 5 }, overall: 5 } } });
  check("оценки: открытые голоса 0.1.x переезжают в сессию", legacy.sessions[0]?.votes?.u?.overall === 5 && legacy.status === "done");
  check("оценки: перенос повторно ничего не меняет", same(L.migrateChapter(closed), closed) && same(L.migrateChapter(open), open));
  check("оценки: чужая шкала → 10", L.migrateChapter({ ...closed, scale: 7 }).scale === 10 && L.migrateChapter({ ...closed, scale: 5 }).scale === 5);

  // Итог главы — среднее сессий, у каждой одинаковый вес
  const ch = {
    criteria: crit, scale: 10, sessions: [
      { id: "s1", status: "closed", stats: st(9, { Сюжет: 10, Бои: 8 }, 4) },
      { id: "s2", status: "closed", stats: st(6, { Сюжет: 6, Бои: null }, 1) },
      { id: "s3", status: "open", stats: st(2, { Сюжет: 2, Бои: 2 }, 3) },
      { id: "s4", status: "closed", stats: st(null, {}, 0) }
    ]
  };
  const cs = L.chapterStats(ch);
  check("оценки: итог главы — среднее закрытых сессий с голосами", cs.sessions === 2 && cs.overall === 7.5, JSON.stringify(cs));
  check("оценки: критерий главы — среднее сессий, где его оценили", cs.perCriterion.Сюжет === 8 && cs.perCriterion.Бои === 8, JSON.stringify(cs.perCriterion));
  check("оценки: глава без сессий — без оценки", L.chapterStats({ criteria: crit, sessions: [] }).overall === null);
  check("оценки: поиск сессии и открытой сессии", L.findSession([ch], "s2")?.session.id === "s2" && L.findOpen([ch])?.session.id === "s3" && !L.findSession([ch], "nope"));

  // Шкала и голос
  check("оценки: голос — только критерии главы и не выше шкалы",
    same(L.cleanScores({ Сюжет: 9, Бои: 0, Чужой: 4 }, crit, 5), { Сюжет: 5 }) && same(L.cleanScores({ Сюжет: "3.6" }, crit, 10), { Сюжет: 4 }));
  check("оценки: шкала — 5 или 10", L.cleanScale(5) === 5 && L.cleanScale("10") === 10 && L.cleanScale(7) === 10 && L.cleanScale(null) === 10);
  check("оценки: шкалу держат только голоса, пустое голосование — нет", L.hasVotes(ch) && !L.hasVotes({ sessions: [{ status: "open", stats: st(null, {}, 0) }] }) && !L.hasVotes({ sessions: [] }));

  // Правка критериев поверх голосов
  const raw = {
    a: { scores: { Сюжет: 8, Бои: 6 }, overall: 7, at: 1 },
    b: { scores: { Бои: 4 }, overall: 4, at: 2 }
  };
  const moved = L.remapRaw(raw, { Сюжет: "История", Бои: "Бои" });
  check("оценки: переименование переносит оценки", same(moved.a.scores, { История: 8, Бои: 6 }) && moved.a.overall === 7 && moved.a.at === 1);
  const dropped = L.remapRaw(raw, { Сюжет: "Сюжет", Бои: null });
  check("оценки: удаление критерия пересчитывает итог голоса, пустой голос уходит", same(dropped, { a: { scores: { Сюжет: 8 }, overall: 8, at: 1 } }), JSON.stringify(dropped));
  check("оценки: статистика после правки", same(L.statsFromRaw(moved, ["История", "Бои", "Музыка"]), { count: 2, overall: 5.5, perCriterion: { История: 8, Бои: 5, Музыка: null } }));
  check("оценки: счёт оценок по критериям", same(L.countByLabel([raw, { c: { scores: { Бои: 1 } } }]), { Сюжет: 1, Бои: 3 }));

  // Список критериев из формы
  check("оценки: пустые выкидываются, пробелы сжимаются", same(L.checkCriteria(["  Сюжет  ", "", "Бои   и  магия"]).list, ["Сюжет", "Бои и магия"]));
  check("оценки: повтор без учёта регистра", L.checkCriteria(["Сюжет", "сюжет"]).dup === "сюжет" && L.checkCriteria(["А", "Б"]).dup === null);
  check("оценки: длинное имя режется", L.cleanLabel("x".repeat(90)).length === 40);

  // Строки
  const lang = (f) => JSON.parse(readFileSync(join(root, "lang", f), "utf8"));
  const ru = lang("ru.json"), en = lang("en.json"), es = lang("es.json");
  check("оценки: ключи ru, en и es совпадают", same(Object.keys(ru).sort(), Object.keys(en).sort()) && same(Object.keys(ru).sort(), Object.keys(es).sort()));
  const used = new Set(["session-ratings.Controls.Open", "session-ratings.App.Title", "session-ratings.Vote.Title"]);
  const files = [
    ...readdirSync(join(root, "scripts")).map((f) => join(root, "scripts", f)),
    ...readdirSync(join(root, "templates")).map((f) => join(root, "templates", f))
  ];
  for (const f of files) {
    const code = readFileSync(f, "utf8");
    for (const m of code.matchAll(/(?:i18n|refuse)\("([\w.]+)"/g)) used.add(`session-ratings.${m[1]}`);
    for (const m of code.matchAll(/"(session-ratings\.[\w.]+)"/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !(k in ru));
  check("оценки: у каждой строки кода есть перевод", !missing.length, missing.join(", "));
  const extra = Object.keys(ru).filter((k) => !used.has(k));
  check("оценки: лишних строк нет", !extra.length, extra.join(", "));
}
