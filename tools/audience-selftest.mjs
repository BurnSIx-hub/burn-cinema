/**
 * Реакции зала — самопроверка логики без Foundry. Её зовёт tools/els-selftest.mjs.
 * Проверяются: записи на диске, чередование записей, просьбы из сокета, подписи.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function runAudienceTests(check) {
  const { REACTIONS, allFiles, pickTake, readCue } = await import(pathToFileURL(join(root, "audience/scripts/logic.mjs")).href);

  const want = allFiles().map((f) => f.split("/").pop()).sort().join();
  const have = readdirSync(join(root, "audience/sounds")).sort().join();
  check("зал: записи на диске — ровно те, что в списке", want === have, `${want} | ${have}`);
  check("зал: каждая запись названа в NOTICE", allFiles().every((f) => readFileSync(join(root, "NOTICE.md"), "utf8").includes(`\`${f.split("/").pop().replace(".ogg", "")}\``)));

  let repeat = 0, outside = 0;
  for (const { id, n } of REACTIONS) {
    const seen = new Set();
    let last;
    for (let i = 0; i < 300; i++) {
      const k = pickTake(id, last);
      if (n > 1 && k === last) repeat++;
      if (!Number.isInteger(k) || k < 1 || k > n) outside++;
      seen.add(last = k);
    }
    check(`зал: ${id} — звучат все записи`, seen.size === n, [...seen].join());
  }
  check("зал: одна запись не играет дважды подряд", !repeat, repeat);
  check("зал: номер записи всегда в пределах", !outside, outside);

  const ok = readCue({ id: "laugh", take: 2, volume: 0.5, at: 7 });
  check("зал: просьба Мастера читается", ok?.id === "laugh" && ok.take === 2 && ok.volume === 0.5 && ok.at === 7);
  check("зал: громкость не выше единицы", readCue({ id: "laugh", take: 1, volume: 50, at: 7 }).volume === 1);
  const bad = [null, {}, { id: "../x", take: 1, volume: 1, at: 7 }, { id: "laugh", take: 99, volume: 1, at: 7 }, { id: "laugh", take: "1", volume: 1, at: 7 }, { id: "laugh", take: 1, volume: "1", at: 7 }, { id: "constructor", take: 1, volume: 1, at: 7 }, { id: "laugh", take: 1, volume: 1 }];
  check("зал: чужое не играет", bad.every((m) => readCue(m) === null));

  const signs = JSON.parse(readFileSync(join(root, "audience/lang/ru.json"), "utf8")).BURNAUDIENCE.Signs;
  check("зал: у каждого табло есть подпись", [...REACTIONS.map((r) => r.id), "stop"].sort().join() === Object.keys(signs).sort().join());
}
